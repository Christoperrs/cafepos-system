import type { Config, Context } from "@netlify/functions";
import { asc, desc, eq } from "drizzle-orm";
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
import { fromCents, parseNumericString, toCents } from "../../server/money.js";

const createInventorySchema = z.object({
  name: z.string().trim().min(1).max(120),
  sku: z.string().trim().max(50).optional().nullable(),
  unit: z.string().trim().min(1).max(20).default("pcs"),
  currentQty: z.number().min(0).default(0),
  minThreshold: z.number().min(0).default(10),
  costPerUnit: z.number().min(0).default(0),
  supplierName: z.string().trim().max(120).optional().nullable(),
});

const adjustStockSchema = z
  .object({
    inventoryItemId: z.number().int().positive().optional(),
    productId: z.number().int().positive().optional(),
    movementType: z.enum(["restock", "waste", "adjustment"]),
    quantityDelta: z.number().refine((n) => n !== 0, "Quantity delta cannot be zero"),
    notes: z.string().trim().min(1).max(300),
  })
  .refine(
    (d) => Boolean(d.inventoryItemId) !== Boolean(d.productId),
    "Provide either inventoryItemId or productId"
  );

export default async (req: Request, context: Context) => {
  try {
    const segments = getPathSegments(req, "/api/inventory");
    const db = getDb();

    if (segments.length === 0 && req.method === "GET") {
      await requireAuth(req, context, ["admin", "cashier", "kitchen"]);
      const lowStockOnly = getSearchParams(req).get("lowStockOnly") === "true";

      const [rawItems, trackedProducts] = await Promise.all([
        db
          .select()
          .from(schema.inventoryItems)
          .orderBy(asc(schema.inventoryItems.id)),
        db
          .select()
          .from(schema.products)
          .where(eq(schema.products.trackStock, true))
          .orderBy(asc(schema.products.id)),
      ]);

      const ingredients = rawItems
        .map((i) => {
          const currentQty = parseNumericString(i.currentQty);
          const minThreshold = parseNumericString(i.minThreshold);
          return {
            id: i.id,
            name: i.name,
            sku: i.sku,
            unit: i.unit,
            currentQty,
            minThreshold,
            isLowStock: currentQty <= minThreshold,
            costPerUnit: fromCents(i.costPerUnitCents),
            supplierName: i.supplierName,
            updatedAt: i.updatedAt,
          };
        })
        .filter((i) => (!lowStockOnly ? true : i.isLowStock));

      const products = trackedProducts
        .map((p) => ({
          id: p.id,
          name: p.name,
          sku: p.sku,
          stockQty: p.stockQty,
          lowStockThreshold: p.lowStockThreshold,
          isLowStock: p.stockQty <= p.lowStockThreshold,
          inStock: p.inStock,
        }))
        .filter((p) => (!lowStockOnly ? true : p.isLowStock));

      return jsonResponse({ ingredients, products });
    }

    if (segments[0] === "movements" && req.method === "GET") {
      await requireAuth(req, context, ["admin"]);
      const rows = await db
        .select()
        .from(schema.stockMovements)
        .orderBy(desc(schema.stockMovements.createdAt))
        .limit(100);
      return jsonResponse({ movements: rows });
    }

    const admin = await requireAuth(req, context, ["admin"]);

    if (segments.length === 0 && req.method === "POST") {
      const body = await parseJsonBody(req, createInventorySchema);
      const [created] = await db
        .insert(schema.inventoryItems)
        .values({
          name: body.name,
          sku: body.sku ?? null,
          unit: body.unit,
          currentQty: body.currentQty.toFixed(3),
          minThreshold: body.minThreshold.toFixed(3),
          costPerUnitCents: toCents(body.costPerUnit),
          supplierName: body.supplierName ?? null,
        })
        .returning();
      return jsonResponse({ ingredient: created }, 201);
    }

    if (segments[0] === "adjust" && req.method === "POST") {
      const body = await parseJsonBody(req, adjustStockSchema);
      const result = await db.transaction(async (tx) => {
        if (body.inventoryItemId) {
          const [item] = await tx
            .select()
            .from(schema.inventoryItems)
            .where(eq(schema.inventoryItems.id, body.inventoryItemId))
            .limit(1);
          if (!item) {
            throw new AppError(404, "INVENTORY_NOT_FOUND", "Inventory item not found");
          }
          const nextQty = parseNumericString(item.currentQty) + body.quantityDelta;
          if (nextQty < 0) {
            throw new AppError(409, "NEGATIVE_STOCK", "Resulting stock cannot be negative");
          }

          const [updated] = await tx
            .update(schema.inventoryItems)
            .set({ currentQty: nextQty.toFixed(3), updatedAt: new Date() })
            .where(eq(schema.inventoryItems.id, item.id))
            .returning();

          await tx.insert(schema.stockMovements).values({
            inventoryItemId: item.id,
            movementType: body.movementType,
            quantityDelta: body.quantityDelta.toFixed(3),
            notes: body.notes,
            createdBy: admin.id,
          });
          return { ingredient: updated };
        }

        const [product] = await tx
          .select()
          .from(schema.products)
          .where(eq(schema.products.id, body.productId!))
          .limit(1);
        if (!product) {
          throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
        }
        const nextStock = product.stockQty + Math.trunc(body.quantityDelta);
        if (nextStock < 0) {
          throw new AppError(409, "NEGATIVE_STOCK", "Resulting stock cannot be negative");
        }

        const [updated] = await tx
          .update(schema.products)
          .set({
            trackStock: true,
            stockQty: nextStock,
            inStock: nextStock > 0,
            updatedAt: new Date(),
          })
          .where(eq(schema.products.id, product.id))
          .returning();

        await tx.insert(schema.stockMovements).values({
          productId: product.id,
          movementType: body.movementType,
          quantityDelta: String(Math.trunc(body.quantityDelta)),
          notes: body.notes,
          createdBy: admin.id,
        });

        return { product: updated };
      });

      await recordAuditLog({
        userId: admin.id,
        action: `inventory.${body.movementType}`,
        entityType: body.inventoryItemId ? "inventory_item" : "product",
        entityId: body.inventoryItemId ?? body.productId!,
        details: { delta: body.quantityDelta, notes: body.notes },
      });

      return jsonResponse(result);
    }

    return jsonResponse(
      { error: { code: "NOT_FOUND", message: "Inventory endpoint not found" } },
      404
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: ["/api/inventory", "/api/inventory/adjust", "/api/inventory/movements"],
  method: ["GET", "POST"],
};
