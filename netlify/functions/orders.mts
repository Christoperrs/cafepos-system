import type { Config, Context } from "@netlify/functions";
import { and, desc, eq, gte, ilike, inArray, lte, or } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../../db/index.js";
import { recordAuditLog, requireAuth } from "../../server/auth.js";
import {
  AppError,
  errorResponse,
  getPathSegments,
  getSearchParams,
  jsonResponse,
  parseJsonBody,
} from "../../server/http.js";
import {
  addItemsToOrder,
  addPaymentsToOrder,
  cancelOrder,
  createOrder,
  generateOrGetReceiptTx,
  getOrderDetails,
  refundOrder,
  serializeOrder,
  updateOrderStatus,
} from "../../server/services/order-engine.js";

const orderItemSchema = z.object({
  productId: z.number().int().positive(),
  variantId: z.number().int().positive().optional().nullable(),
  modifierIds: z.array(z.number().int().positive()).optional(),
  quantity: z.number().int().positive().max(100),
  note: z.string().max(300).optional().nullable(),
  splitGroup: z.number().int().positive().default(1),
});

const paymentSchema = z.object({
  method: z.enum(["cash", "card", "mobile"]),
  amount: z.number().positive().optional(),
  tendered: z.number().min(0).optional(),
  referenceCode: z.string().max(100).optional().nullable(),
  splitGroup: z.number().int().positive().optional().nullable(),
});

const createOrderSchema = z.object({
  orderType: z.enum(["dine-in", "takeaway", "delivery"]),
  tableId: z.number().int().positive().optional().nullable(),
  tableNumber: z.string().trim().max(30).optional().nullable(),
  customerId: z.number().int().positive().optional().nullable(),
  customerName: z.string().trim().max(120).optional().nullable(),
  customerPhone: z.string().trim().max(40).optional().nullable(),
  deliveryAddress: z.string().trim().max(500).optional().nullable(),
  promoCode: z.string().trim().max(40).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  payLater: z.boolean().default(false),
  items: z.array(orderItemSchema).min(1, "Order must contain at least one item"),
  payments: z.array(paymentSchema).optional(),
  paymentMethod: z.enum(["cash", "card", "mobile"]).optional(),
  tendered: z.number().min(0).optional(),
});

const addItemsSchema = z.object({
  items: z.array(orderItemSchema).min(1),
});

const addPaymentsSchema = z.object({
  payments: z.array(paymentSchema).min(1),
});

const updateStatusSchema = z.object({
  status: z.enum([
    "pending",
    "preparing",
    "ready",
    "served",
    "completed",
    "cancelled",
  ]),
  reason: z.string().max(300).optional(),
});

const cancelSchema = z.object({
  reason: z.string().trim().min(1).max(300).default("Cancelled by staff"),
});

const refundSchema = z.object({
  amount: z.number().positive().optional(),
  paymentId: z.number().int().positive().optional(),
  reason: z.string().trim().min(1).max(300),
  restoreStock: z.boolean().default(true),
});

export default async (req: Request, context: Context) => {
  try {
    const user = await requireAuth(req, context, ["admin", "cashier", "waiter"]);
    const segments = getPathSegments(req, "/api/orders");
    const db = getDb();

    // GET /api/orders (safe filtering - fixes frontend Filters crash)
    if (segments.length === 0 && req.method === "GET") {
      const sp = getSearchParams(req);
      const status = sp.get("status");
      const orderType = sp.get("orderType");
      const paymentStatus = sp.get("paymentStatus");
      const search = sp.get("search")?.trim();
      const startDate = sp.get("startDate");
      const endDate = sp.get("endDate");
      const limit = Math.min(Math.max(Number(sp.get("limit")) || 50, 1), 200);

      const conditions = [];
      if (status) {
        conditions.push(
          eq(
            schema.orders.status,
            status as typeof schema.orders.$inferSelect.status
          )
        );
      }
      if (orderType) {
        conditions.push(
          eq(
            schema.orders.orderType,
            orderType as typeof schema.orders.$inferSelect.orderType
          )
        );
      }
      if (paymentStatus) {
        conditions.push(
          eq(
            schema.orders.paymentStatus,
            paymentStatus as typeof schema.orders.$inferSelect.paymentStatus
          )
        );
      }
      if (startDate) {
        const d = new Date(startDate);
        if (!Number.isNaN(d.getTime())) {
          conditions.push(gte(schema.orders.createdAt, d));
        }
      }
      if (endDate) {
        const d = new Date(endDate);
        if (!Number.isNaN(d.getTime())) {
          // Include full end day if date-only string provided
          if (endDate.length === 10) d.setUTCHours(23, 59, 59, 999);
          conditions.push(lte(schema.orders.createdAt, d));
        }
      }
      if (search) {
        conditions.push(
          or(
            ilike(schema.orders.orderNumber, `%${search}%`),
            ilike(schema.orders.customerName, `%${search}%`),
            ilike(schema.orders.tableNumber, `%${search}%`)
          )!
        );
      }

      const orderRows =
        conditions.length > 0
          ? await db
              .select()
              .from(schema.orders)
              .where(and(...conditions))
              .orderBy(desc(schema.orders.createdAt))
              .limit(limit)
          : await db
              .select()
              .from(schema.orders)
              .orderBy(desc(schema.orders.createdAt))
              .limit(limit);

      const orderIds = orderRows.map((o) => o.id);
      const [items, paymentRows] =
        orderIds.length > 0
          ? await Promise.all([
              db
                .select()
                .from(schema.orderItems)
                .where(inArray(schema.orderItems.orderId, orderIds)),
              db
                .select()
                .from(schema.payments)
                .where(inArray(schema.payments.orderId, orderIds)),
            ])
          : [[], []];

      const itemIds = items.map((i) => i.id);
      const itemMods =
        itemIds.length > 0
          ? await db
              .select()
              .from(schema.orderItemModifiers)
              .where(inArray(schema.orderItemModifiers.orderItemId, itemIds))
          : [];

      return jsonResponse({
        orders: orderRows.map((o) =>
          serializeOrder(
            o,
            items.filter((i) => i.orderId === o.id),
            itemMods,
            paymentRows.filter((p) => p.orderId === o.id)
          )
        ),
      });
    }

    // POST /api/orders
    if (segments.length === 0 && req.method === "POST") {
      const body = await parseJsonBody(req, createOrderSchema);
      const order = await createOrder(body, user);
      return jsonResponse({ order }, 201);
    }

    const orderId = Number(segments[0]);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      throw new AppError(400, "INVALID_ID", "Invalid order ID");
    }

    // GET /api/orders/:id
    if (segments.length === 1 && req.method === "GET") {
      const order = await getOrderDetails(orderId);
      return jsonResponse({ order });
    }

    const subResource = segments[1];

    // PATCH /api/orders/:id/status
    if (subResource === "status" && req.method === "PATCH") {
      const body = await parseJsonBody(req, updateStatusSchema);
      const order = await updateOrderStatus(orderId, body.status, user, body.reason);
      await recordAuditLog({
        userId: user.id,
        action: `order.status.${body.status}`,
        entityType: "order",
        entityId: orderId,
        details: body.reason ? { reason: body.reason } : undefined,
      });
      return jsonResponse({ order });
    }

    // POST /api/orders/:id/items (Open Tab add items)
    if (subResource === "items" && req.method === "POST") {
      const body = await parseJsonBody(req, addItemsSchema);
      const order = await addItemsToOrder(orderId, body.items, user);
      return jsonResponse({ order });
    }

    // POST /api/orders/:id/payments (Pay / Split Bill)
    if (subResource === "payments" && req.method === "POST") {
      const body = await parseJsonBody(req, addPaymentsSchema);
      const order = await addPaymentsToOrder(orderId, body.payments, user);
      return jsonResponse({ order });
    }

    // POST /api/orders/:id/cancel
    if (subResource === "cancel" && req.method === "POST") {
      const body = await parseJsonBody(req, cancelSchema);
      const order = await cancelOrder(orderId, user, body.reason);
      await recordAuditLog({
        userId: user.id,
        action: "order.cancelled",
        entityType: "order",
        entityId: orderId,
        details: { reason: body.reason },
      });
      return jsonResponse({ order });
    }

    // POST /api/orders/:id/refund (Admin only)
    if (subResource === "refund" && req.method === "POST") {
      const admin = await requireAuth(req, context, ["admin"]);
      const body = await parseJsonBody(req, refundSchema);
      const order = await refundOrder({
        orderId,
        amount: body.amount,
        paymentId: body.paymentId,
        reason: body.reason,
        restoreStock: body.restoreStock,
        user: admin,
      });
      await recordAuditLog({
        userId: admin.id,
        action: "order.refunded",
        entityType: "order",
        entityId: orderId,
        details: {
          amount: body.amount ?? "full",
          reason: body.reason,
          restoreStock: body.restoreStock,
        },
      });
      return jsonResponse({ order });
    }

    // GET /api/orders/:id/receipt | POST /api/orders/:id/receipt/print
    if (subResource === "receipt") {
      const incrementPrint =
        segments[2] === "print" && req.method === "POST";
      if (req.method === "GET" || incrementPrint) {
        const receipt = await db.transaction((tx) =>
          generateOrGetReceiptTx(tx, orderId, incrementPrint)
        );
        return jsonResponse({ receipt });
      }
    }

    return jsonResponse(
      { error: { code: "NOT_FOUND", message: "Order route not found" } },
      404
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: [
    "/api/orders",
    "/api/orders/:id",
    "/api/orders/:id/status",
    "/api/orders/:id/items",
    "/api/orders/:id/payments",
    "/api/orders/:id/cancel",
    "/api/orders/:id/refund",
    "/api/orders/:id/receipt",
    "/api/orders/:id/receipt/print",
  ],
  method: ["GET", "POST", "PATCH"],
};
