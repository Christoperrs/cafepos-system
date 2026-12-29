import type { Config, Context } from "@netlify/functions";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../../db/index.js";
import { recordAuditLog, requireAuth } from "../../server/auth.js";
import {
  AppError,
  errorResponse,
  getPathSegments,
  jsonResponse,
  parseJsonBody,
} from "../../server/http.js";
import { fromCents, toCents } from "../../server/money.js";

const openShiftSchema = z.object({
  openingCash: z.number().min(0).default(0),
  notes: z.string().max(300).optional().nullable(),
});

const cashMovementSchema = z.object({
  type: z.enum(["cash_in", "cash_out"]),
  amount: z.number().positive(),
  reason: z.string().trim().min(1).max(300),
});

const closeShiftSchema = z.object({
  actualCash: z.number().min(0),
  notes: z.string().max(500).optional().nullable(),
});

function serializeShift(s: typeof schema.shifts.$inferSelect) {
  return {
    id: s.id,
    openedBy: s.openedBy,
    closedBy: s.closedBy,
    status: s.status,
    openingCash: fromCents(s.openingCashCents),
    expectedCash:
      s.expectedCashCents !== null ? fromCents(s.expectedCashCents) : null,
    actualCash:
      s.actualCashCents !== null ? fromCents(s.actualCashCents) : null,
    variance: s.varianceCents !== null ? fromCents(s.varianceCents) : null,
    notes: s.notes,
    openedAt: s.openedAt,
    closedAt: s.closedAt,
  };
}

export default async (req: Request, context: Context) => {
  try {
    const user = await requireAuth(req, context, ["admin", "cashier"]);
    const segments = getPathSegments(req, "/api/shifts");
    const db = getDb();

    if (segments.length === 0 && req.method === "GET") {
      const rows = await db
        .select()
        .from(schema.shifts)
        .orderBy(desc(schema.shifts.openedAt))
        .limit(30);
      return jsonResponse({ shifts: rows.map(serializeShift) });
    }

    if (segments[0] === "current" && req.method === "GET") {
      const [current] = await db
        .select()
        .from(schema.shifts)
        .where(eq(schema.shifts.status, "open"))
        .orderBy(desc(schema.shifts.openedAt))
        .limit(1);

      if (!current) return jsonResponse({ shift: null });

      const movements = await db
        .select()
        .from(schema.cashDrawerMovements)
        .where(eq(schema.cashDrawerMovements.shiftId, current.id))
        .orderBy(desc(schema.cashDrawerMovements.createdAt));

      const netMovementCents = movements.reduce((sum, m) => {
        if (m.type === "cash_in" || m.type === "sale_cash") {
          return sum + m.amountCents;
        }
        return sum - m.amountCents;
      }, 0);

      return jsonResponse({
        shift: {
          ...serializeShift(current),
          runningExpectedCash: fromCents(
            current.openingCashCents + netMovementCents
          ),
          movements: movements.map((m) => ({
            id: m.id,
            type: m.type,
            amount: fromCents(m.amountCents),
            reason: m.reason,
            orderId: m.orderId,
            createdAt: m.createdAt,
          })),
        },
      });
    }

    if (segments[0] === "open" && req.method === "POST") {
      const body = await parseJsonBody(req, openShiftSchema);
      const [existing] = await db
        .select()
        .from(schema.shifts)
        .where(eq(schema.shifts.status, "open"))
        .limit(1);

      if (existing) {
        throw new AppError(
          409,
          "SHIFT_ALREADY_OPEN",
          `Shift #${existing.id} is already open. Close it before opening a new shift.`
        );
      }

      const [created] = await db
        .insert(schema.shifts)
        .values({
          openedBy: user.id,
          status: "open",
          openingCashCents: toCents(body.openingCash),
          notes: body.notes ?? null,
        })
        .returning();

      await recordAuditLog({
        userId: user.id,
        action: "shift.opened",
        entityType: "shift",
        entityId: created.id,
        details: { openingCash: body.openingCash },
      });

      return jsonResponse({ shift: serializeShift(created) }, 201);
    }

    const shiftId = Number(segments[0]);
    if (!Number.isInteger(shiftId) || shiftId <= 0) {
      throw new AppError(400, "INVALID_ID", "Invalid shift ID");
    }

    if (segments[1] === "cash-movement" && req.method === "POST") {
      const body = await parseJsonBody(req, cashMovementSchema);
      const [shift] = await db
        .select()
        .from(schema.shifts)
        .where(eq(schema.shifts.id, shiftId))
        .limit(1);
      if (!shift || shift.status !== "open") {
        throw new AppError(409, "SHIFT_NOT_OPEN", "Shift is not open");
      }

      const [movement] = await db
        .insert(schema.cashDrawerMovements)
        .values({
          shiftId,
          type: body.type,
          amountCents: toCents(body.amount),
          reason: body.reason,
          performedBy: user.id,
        })
        .returning();

      return jsonResponse(
        {
          movement: {
            id: movement.id,
            type: movement.type,
            amount: fromCents(movement.amountCents),
            reason: movement.reason,
            createdAt: movement.createdAt,
          },
        },
        201
      );
    }

    if (segments[1] === "close" && req.method === "POST") {
      const body = await parseJsonBody(req, closeShiftSchema);
      const closed = await db.transaction(async (tx) => {
        const [shift] = await tx
          .select()
          .from(schema.shifts)
          .where(eq(schema.shifts.id, shiftId))
          .limit(1);
        if (!shift || shift.status !== "open") {
          throw new AppError(409, "SHIFT_NOT_OPEN", "Shift is already closed or missing");
        }

        const movements = await tx
          .select()
          .from(schema.cashDrawerMovements)
          .where(eq(schema.cashDrawerMovements.shiftId, shiftId));

        const netMovementCents = movements.reduce((sum, m) => {
          if (m.type === "cash_in" || m.type === "sale_cash") {
            return sum + m.amountCents;
          }
          return sum - m.amountCents;
        }, 0);

        const expectedCashCents = shift.openingCashCents + netMovementCents;
        const actualCashCents = toCents(body.actualCash);
        const varianceCents = actualCashCents - expectedCashCents;

        const [updated] = await tx
          .update(schema.shifts)
          .set({
            status: "closed",
            closedBy: user.id,
            expectedCashCents,
            actualCashCents,
            varianceCents,
            notes: body.notes ?? shift.notes,
            closedAt: new Date(),
          })
          .where(eq(schema.shifts.id, shiftId))
          .returning();

        if (varianceCents !== 0) {
          await tx.insert(schema.notifications).values({
            type: "shift_alert",
            title: `Shift #${shiftId} Cash Variance`,
            message: `Shift closed with variance of ${fromCents(varianceCents)} (expected ${fromCents(expectedCashCents)}, actual ${fromCents(actualCashCents)}).`,
            targetRole: "admin",
            referenceType: "shift",
            referenceId: shiftId,
          });
        }

        return updated;
      });

      await recordAuditLog({
        userId: user.id,
        action: "shift.closed",
        entityType: "shift",
        entityId: shiftId,
        details: {
          expectedCash: fromCents(closed.expectedCashCents ?? 0),
          actualCash: fromCents(closed.actualCashCents ?? 0),
          variance: fromCents(closed.varianceCents ?? 0),
        },
      });

      return jsonResponse({ shift: serializeShift(closed) });
    }

    return jsonResponse(
      { error: { code: "NOT_FOUND", message: "Shift route not found" } },
      404
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: [
    "/api/shifts",
    "/api/shifts/current",
    "/api/shifts/open",
    "/api/shifts/:id/cash-movement",
    "/api/shifts/:id/close",
  ],
  method: ["GET", "POST"],
};
