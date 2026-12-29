import type { Config, Context } from "@netlify/functions";
import { asc, desc, eq, ilike, or } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../../db/index.js";
import { requireAuth } from "../../server/auth.js";
import {
  AppError,
  errorResponse,
  getPathSegments,
  getSearchParams,
  jsonResponse,
  parseJsonBody,
} from "../../server/http.js";
import { fromCents, toCents } from "../../server/money.js";

const customerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(40).optional().nullable(),
  email: z.string().trim().email().optional().nullable(),
  defaultAddress: z.string().trim().max(500).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
});

const promotionSchema = z.object({
  code: z.string().trim().min(2).max(40),
  name: z.string().trim().min(1).max(120),
  discountType: z.enum(["percentage", "fixed_amount"]),
  discountValue: z.number().positive(),
  minOrder: z.number().min(0).default(0),
  maxDiscount: z.number().positive().optional().nullable(),
  usageLimit: z.number().int().positive().optional().nullable(),
  startsAt: z.string().datetime().optional().nullable(),
  endsAt: z.string().datetime().optional().nullable(),
  isActive: z.boolean().default(true),
});

const validatePromoSchema = z.object({
  code: z.string().trim().min(1),
  subtotal: z.number().min(0),
});

function serializeCustomer(c: typeof schema.customers.$inferSelect) {
  return {
    id: c.id,
    name: c.name,
    phone: c.phone,
    email: c.email,
    defaultAddress: c.defaultAddress,
    loyaltyPoints: c.loyaltyPoints,
    totalSpent: fromCents(c.totalSpentCents),
    visitsCount: c.visitsCount,
    notes: c.notes,
    createdAt: c.createdAt,
  };
}

function serializePromo(p: typeof schema.promotions.$inferSelect) {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    discountType: p.discountType,
    discountValue:
      p.discountType === "percentage"
        ? p.discountValue
        : fromCents(p.discountValue),
    minOrder: fromCents(p.minOrderCents),
    maxDiscount:
      p.maxDiscountCents !== null ? fromCents(p.maxDiscountCents) : null,
    usageLimit: p.usageLimit,
    usedCount: p.usedCount,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
    isActive: p.isActive,
  };
}

export default async (req: Request, context: Context) => {
  try {
    const user = await requireAuth(req, context, ["admin", "cashier", "waiter"]);
    const url = new URL(req.url);
    const db = getDb();

    // ---------------- CUSTOMERS ----------------
    if (url.pathname.startsWith("/api/customers")) {
      const segments = getPathSegments(req, "/api/customers");

      if (segments.length === 0 && req.method === "GET") {
        const search = getSearchParams(req).get("search")?.trim();
        const rows = search
          ? await db
              .select()
              .from(schema.customers)
              .where(
                or(
                  ilike(schema.customers.name, `%${search}%`),
                  ilike(schema.customers.phone, `%${search}%`),
                  ilike(schema.customers.email, `%${search}%`)
                )
              )
              .orderBy(asc(schema.customers.id))
          : await db
              .select()
              .from(schema.customers)
              .orderBy(asc(schema.customers.id));
        return jsonResponse({ customers: rows.map(serializeCustomer) });
      }

      if (segments.length === 0 && req.method === "POST") {
        const body = await parseJsonBody(req, customerSchema);
        const [created] = await db
          .insert(schema.customers)
          .values({
            name: body.name,
            phone: body.phone ?? null,
            email: body.email?.toLowerCase() ?? null,
            defaultAddress: body.defaultAddress ?? null,
            notes: body.notes ?? null,
          })
          .returning();
        return jsonResponse({ customer: serializeCustomer(created) }, 201);
      }

      const id = Number(segments[0]);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, "INVALID_ID", "Invalid customer ID");
      }

      if (segments[1] === "loyalty" && req.method === "GET") {
        const txs = await db
          .select()
          .from(schema.loyaltyTransactions)
          .where(eq(schema.loyaltyTransactions.customerId, id))
          .orderBy(desc(schema.loyaltyTransactions.createdAt));
        return jsonResponse({ transactions: txs });
      }

      if (segments.length === 1 && req.method === "PATCH") {
        const body = await parseJsonBody(req, customerSchema.partial());
        const [updated] = await db
          .update(schema.customers)
          .set({
            ...body,
            email:
              body.email !== undefined
                ? body.email?.toLowerCase() ?? null
                : undefined,
            updatedAt: new Date(),
          })
          .where(eq(schema.customers.id, id))
          .returning();
        if (!updated) {
          throw new AppError(404, "CUSTOMER_NOT_FOUND", "Customer not found");
        }
        return jsonResponse({ customer: serializeCustomer(updated) });
      }
    }

    // ---------------- PROMOTIONS ----------------
    if (url.pathname.startsWith("/api/promotions")) {
      const segments = getPathSegments(req, "/api/promotions");

      if (segments.length === 0 && req.method === "GET") {
        const rows = await db
          .select()
          .from(schema.promotions)
          .orderBy(asc(schema.promotions.id));
        return jsonResponse({ promotions: rows.map(serializePromo) });
      }

      if (segments[0] === "validate" && req.method === "POST") {
        const body = await parseJsonBody(req, validatePromoSchema);
        const code = body.code.toUpperCase();
        const [promo] = await db
          .select()
          .from(schema.promotions)
          .where(eq(schema.promotions.code, code))
          .limit(1);

        if (!promo || !promo.isActive) {
          throw new AppError(404, "INVALID_PROMO", "Promo code not found or inactive");
        }
        const subtotalCents = toCents(body.subtotal);
        if (subtotalCents < promo.minOrderCents) {
          throw new AppError(
            400,
            "PROMO_MIN_ORDER",
            `Minimum order of ${fromCents(promo.minOrderCents)} required`
          );
        }
        let discountCents =
          promo.discountType === "percentage"
            ? Math.round((subtotalCents * promo.discountValue) / 100)
            : promo.discountValue;
        if (promo.maxDiscountCents !== null) {
          discountCents = Math.min(discountCents, promo.maxDiscountCents);
        }
        discountCents = Math.min(discountCents, subtotalCents);

        return jsonResponse({
          valid: true,
          promotion: serializePromo(promo),
          discount: fromCents(discountCents),
        });
      }

      if (user.role !== "admin") {
        throw new AppError(403, "FORBIDDEN", "Only admins can manage promotions");
      }

      if (segments.length === 0 && req.method === "POST") {
        const body = await parseJsonBody(req, promotionSchema);
        const [created] = await db
          .insert(schema.promotions)
          .values({
            code: body.code.toUpperCase(),
            name: body.name,
            discountType: body.discountType,
            discountValue:
              body.discountType === "percentage"
                ? Math.min(100, Math.round(body.discountValue))
                : toCents(body.discountValue),
            minOrderCents: toCents(body.minOrder),
            maxDiscountCents:
              body.maxDiscount !== undefined && body.maxDiscount !== null
                ? toCents(body.maxDiscount)
                : null,
            usageLimit: body.usageLimit ?? null,
            startsAt: body.startsAt ? new Date(body.startsAt) : null,
            endsAt: body.endsAt ? new Date(body.endsAt) : null,
            isActive: body.isActive,
          })
          .returning();
        return jsonResponse({ promotion: serializePromo(created) }, 201);
      }

      if (segments.length === 1 && req.method === "PATCH") {
        const id = Number(segments[0]);
        if (!Number.isInteger(id) || id <= 0) {
          throw new AppError(400, "INVALID_ID", "Invalid promotion ID");
        }
        const body = await parseJsonBody(req, promotionSchema.partial());
        const updates: Partial<typeof schema.promotions.$inferInsert> = {};
        if (body.name !== undefined) updates.name = body.name;
        if (body.isActive !== undefined) updates.isActive = body.isActive;
        if (body.usageLimit !== undefined) updates.usageLimit = body.usageLimit;
        const [updated] = await db
          .update(schema.promotions)
          .set(updates)
          .where(eq(schema.promotions.id, id))
          .returning();
        if (!updated) {
          throw new AppError(404, "PROMO_NOT_FOUND", "Promotion not found");
        }
        return jsonResponse({ promotion: serializePromo(updated) });
      }
    }

    return jsonResponse(
      { error: { code: "NOT_FOUND", message: "Route not found" } },
      404
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: [
    "/api/customers",
    "/api/customers/:id",
    "/api/customers/:id/loyalty",
    "/api/promotions",
    "/api/promotions/validate",
    "/api/promotions/:id",
  ],
  method: ["GET", "POST", "PATCH"],
};
