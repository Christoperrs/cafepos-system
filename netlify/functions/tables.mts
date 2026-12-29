import type { Config, Context } from "@netlify/functions";
import { asc, eq } from "drizzle-orm";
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

const createTableSchema = z.object({
  tableNumber: z.string().trim().min(1).max(30),
  zone: z.string().trim().min(1).max(50).default("Main Floor"),
  capacity: z.number().int().min(1).max(30).default(4),
});

const updateTableSchema = z.object({
  tableNumber: z.string().trim().min(1).max(30).optional(),
  zone: z.string().trim().min(1).max(50).optional(),
  capacity: z.number().int().min(1).max(30).optional(),
  status: z.enum(["available", "occupied", "reserved", "cleaning"]).optional(),
  isActive: z.boolean().optional(),
});

const transferTableSchema = z.object({
  orderId: z.number().int().positive(),
  targetTableId: z.number().int().positive(),
});

export default async (req: Request, context: Context) => {
  try {
    const user = await requireAuth(req, context, ["admin", "cashier", "waiter"]);
    const segments = getPathSegments(req, "/api/tables");
    const db = getDb();

    if (segments.length === 0 && req.method === "GET") {
      const tables = await db
        .select()
        .from(schema.cafeTables)
        .where(eq(schema.cafeTables.isActive, true))
        .orderBy(asc(schema.cafeTables.id));
      return jsonResponse({ tables });
    }

    if (segments.length === 0 && req.method === "POST") {
      if (user.role !== "admin") {
        throw new AppError(403, "FORBIDDEN", "Only admins can create tables");
      }
      const body = await parseJsonBody(req, createTableSchema);
      const [created] = await db
        .insert(schema.cafeTables)
        .values(body)
        .returning();
      return jsonResponse({ table: created }, 201);
    }

    if (segments[0] === "transfer" && req.method === "POST") {
      const body = await parseJsonBody(req, transferTableSchema);
      const result = await db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(schema.orders)
          .where(eq(schema.orders.id, body.orderId))
          .limit(1);
        if (!order || order.orderType !== "dine-in") {
          throw new AppError(404, "ORDER_NOT_FOUND", "Dine-in order not found");
        }
        if (order.status === "completed" || order.status === "cancelled") {
          throw new AppError(409, "ORDER_CLOSED", "Cannot transfer closed order");
        }

        const [target] = await tx
          .select()
          .from(schema.cafeTables)
          .where(eq(schema.cafeTables.id, body.targetTableId))
          .limit(1);
        if (!target || !target.isActive) {
          throw new AppError(404, "TABLE_NOT_FOUND", "Target table not found");
        }
        if (target.status === "occupied" && target.currentOrderId) {
          throw new AppError(409, "TABLE_OCCUPIED", `Table ${target.tableNumber} is already occupied`);
        }

        const now = new Date();
        if (order.tableId) {
          await tx
            .update(schema.cafeTables)
            .set({ status: "available", currentOrderId: null, updatedAt: now })
            .where(eq(schema.cafeTables.id, order.tableId));
        }

        await tx
          .update(schema.cafeTables)
          .set({ status: "occupied", currentOrderId: order.id, updatedAt: now })
          .where(eq(schema.cafeTables.id, target.id));

        const [updatedOrder] = await tx
          .update(schema.orders)
          .set({
            tableId: target.id,
            tableNumber: target.tableNumber,
            updatedAt: now,
          })
          .where(eq(schema.orders.id, order.id))
          .returning();

        return { order: updatedOrder, table: target };
      });

      await recordAuditLog({
        userId: user.id,
        action: "table.transferred",
        entityType: "order",
        entityId: body.orderId,
        details: { targetTableId: body.targetTableId },
      });

      return jsonResponse(result);
    }

    if (segments.length === 1) {
      const id = Number(segments[0]);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, "INVALID_ID", "Invalid table ID");
      }

      if (req.method === "PATCH") {
        const body = await parseJsonBody(req, updateTableSchema);
        const updates: Partial<typeof schema.cafeTables.$inferInsert> = {
          updatedAt: new Date(),
        };
        if (body.tableNumber !== undefined) updates.tableNumber = body.tableNumber;
        if (body.zone !== undefined) updates.zone = body.zone;
        if (body.capacity !== undefined) updates.capacity = body.capacity;
        if (body.isActive !== undefined) updates.isActive = body.isActive;
        if (body.status !== undefined) {
          updates.status = body.status;
          if (body.status === "available") {
            updates.currentOrderId = null;
          }
        }

        const [updated] = await db
          .update(schema.cafeTables)
          .set(updates)
          .where(eq(schema.cafeTables.id, id))
          .returning();

        if (!updated) throw new AppError(404, "TABLE_NOT_FOUND", "Table not found");
        return jsonResponse({ table: updated });
      }
    }

    return jsonResponse(
      { error: { code: "METHOD_NOT_ALLOWED", message: "Unsupported route or method" } },
      405
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: ["/api/tables", "/api/tables/transfer", "/api/tables/:id"],
  method: ["GET", "POST", "PATCH"],
};
