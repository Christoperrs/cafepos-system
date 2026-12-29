import type { Config, Context } from "@netlify/functions";
import { and, asc, eq, inArray } from "drizzle-orm";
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

const itemStatusSchema = z.object({
  prepStatus: z.enum(["pending", "preparing", "ready", "served"]),
});

export default async (req: Request, context: Context) => {
  try {
    await requireAuth(req, context, ["admin", "cashier", "waiter", "kitchen"]);
    const segments = getPathSegments(req, "/api/kitchen");
    const db = getDb();

    // GET /api/kitchen/queue?station=bar|kitchen|pastry
    if (segments[0] === "queue" && req.method === "GET") {
      const station = getSearchParams(req).get("station");

      const activeOrders = await db
        .select()
        .from(schema.orders)
        .where(
          inArray(schema.orders.status, ["pending", "preparing", "ready"])
        )
        .orderBy(asc(schema.orders.createdAt));

      const orderIds = activeOrders.map((o) => o.id);
      if (orderIds.length === 0) {
        return jsonResponse({ tickets: [] });
      }

      const itemConditions = [inArray(schema.orderItems.orderId, orderIds)];
      if (station && ["bar", "kitchen", "pastry"].includes(station)) {
        itemConditions.push(
          eq(
            schema.orderItems.prepStation,
            station as "bar" | "kitchen" | "pastry"
          )
        );
      }

      const items = await db
        .select()
        .from(schema.orderItems)
        .where(and(...itemConditions))
        .orderBy(asc(schema.orderItems.id));

      const itemIds = items.map((i) => i.id);
      const mods =
        itemIds.length > 0
          ? await db
              .select()
              .from(schema.orderItemModifiers)
              .where(inArray(schema.orderItemModifiers.orderItemId, itemIds))
          : [];

      const tickets = activeOrders
        .map((o) => {
          const orderItems = items
            .filter((i) => i.orderId === o.id && i.prepStatus !== "cancelled")
            .map((i) => ({
              id: i.id,
              productName: i.productName,
              variantName: i.variantName,
              prepStation: i.prepStation,
              prepStatus: i.prepStatus,
              quantity: i.quantity,
              note: i.note,
              modifiers: mods
                .filter((m) => m.orderItemId === i.id)
                .map((m) => m.modifierName),
            }));
          if (orderItems.length === 0) return null;
          return {
            orderId: o.id,
            orderNumber: o.orderNumber,
            orderType: o.orderType,
            orderStatus: o.status,
            tableNumber: o.tableNumber,
            customerName: o.customerName,
            createdAt: o.createdAt,
            items: orderItems,
          };
        })
        .filter(Boolean);

      return jsonResponse({ tickets });
    }

    // PATCH /api/kitchen/items/:itemId
    if (segments[0] === "items" && segments[1] && req.method === "PATCH") {
      const itemId = Number(segments[1]);
      if (!Number.isInteger(itemId) || itemId <= 0) {
        throw new AppError(400, "INVALID_ID", "Invalid order item ID");
      }

      const body = await parseJsonBody(req, itemStatusSchema);
      const result = await db.transaction(async (tx) => {
        const [item] = await tx
          .select()
          .from(schema.orderItems)
          .where(eq(schema.orderItems.id, itemId))
          .limit(1);
        if (!item) {
          throw new AppError(404, "ITEM_NOT_FOUND", "Order item not found");
        }
        if (item.prepStatus === "cancelled") {
          throw new AppError(409, "ITEM_CANCELLED", "Cannot update cancelled item");
        }

        const now = new Date();
        const [updatedItem] = await tx
          .update(schema.orderItems)
          .set({
            prepStatus: body.prepStatus,
            preparedAt: body.prepStatus === "ready" ? now : item.preparedAt,
          })
          .where(eq(schema.orderItems.id, itemId))
          .returning();

        // Sync parent order prep status automatically
        const siblingItems = await tx
          .select()
          .from(schema.orderItems)
          .where(eq(schema.orderItems.orderId, item.orderId));

        const activeSiblings = siblingItems.filter(
          (s) => s.prepStatus !== "cancelled"
        );
        const allReadyOrServed =
          activeSiblings.length > 0 &&
          activeSiblings.every(
            (s) => s.prepStatus === "ready" || s.prepStatus === "served"
          );
        const anyPreparing = activeSiblings.some(
          (s) => s.prepStatus === "preparing"
        );

        const [order] = await tx
          .select()
          .from(schema.orders)
          .where(eq(schema.orders.id, item.orderId))
          .limit(1);

        if (order && order.status !== "completed" && order.status !== "cancelled") {
          if (allReadyOrServed && order.status !== "ready") {
            await tx
              .update(schema.orders)
              .set({ status: "ready", updatedAt: now })
              .where(eq(schema.orders.id, order.id));

            await tx.insert(schema.notifications).values({
              type: "order_ready",
              title: `Order ${order.orderNumber} Ready`,
              message: `All items for ${order.orderNumber} are ready.`,
              targetRole: "waiter",
              referenceType: "order",
              referenceId: order.id,
            });
          } else if (anyPreparing && order.status === "pending") {
            await tx
              .update(schema.orders)
              .set({ status: "preparing", updatedAt: now })
              .where(eq(schema.orders.id, order.id));
          }
        }

        return updatedItem;
      });

      return jsonResponse({ item: result });
    }

    return jsonResponse(
      { error: { code: "NOT_FOUND", message: "Kitchen endpoint not found" } },
      404
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: ["/api/kitchen/queue", "/api/kitchen/items/:itemId"],
  method: ["GET", "PATCH"],
};
