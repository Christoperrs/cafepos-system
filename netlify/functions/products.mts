import type { Config, Context } from "@netlify/functions";
import { and, asc, eq, ilike, inArray, or } from "drizzle-orm";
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
import { fromCents, toCents } from "../../server/money.js";

const variantInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  price: z.number().min(0), // price delta in dollars (matches frontend +$X.XX)
  skuSuffix: z.string().trim().max(20).optional().nullable(),
  isDefault: z.boolean().default(false),
});

const productCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  price: z.number().min(0),
  costPrice: z.number().min(0).default(0),
  categoryId: z.number().int().positive(),
  sku: z.string().trim().max(50).optional().nullable(),
  imageUrl: z.string().url().optional().nullable(),
  inStock: z.boolean().default(true),
  trackStock: z.boolean().default(false),
  stockQty: z.number().int().min(0).default(0),
  lowStockThreshold: z.number().int().min(0).default(10),
  variants: z.array(variantInputSchema).default([]),
  modifierGroupIds: z.array(z.number().int().positive()).default([]),
});

const productUpdateSchema = productCreateSchema.partial();

const modifierGroupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  selectionType: z.enum(["single", "multiple"]).default("single"),
  isRequired: z.boolean().default(false),
  minSelect: z.number().int().min(0).default(0),
  maxSelect: z.number().int().min(1).default(1),
  modifiers: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        priceDelta: z.number().min(0).default(0),
        isAvailable: z.boolean().default(true),
      })
    )
    .default([]),
});

async function hydrateProducts(productRows: Array<typeof schema.products.$inferSelect>) {
  if (productRows.length === 0) return [];
  const db = getDb();
  const productIds = productRows.map((p) => p.id);

  const [variants, catRows, pmgRows] = await Promise.all([
    db
      .select()
      .from(schema.productVariants)
      .where(inArray(schema.productVariants.productId, productIds))
      .orderBy(asc(schema.productVariants.id)),
    db.select().from(schema.categories),
    db
      .select()
      .from(schema.productModifierGroups)
      .where(inArray(schema.productModifierGroups.productId, productIds))
      .orderBy(asc(schema.productModifierGroups.sortOrder)),
  ]);

  const modGroupIds = [...new Set(pmgRows.map((r) => r.modifierGroupId))];
  const [modGroups, modItems] =
    modGroupIds.length > 0
      ? await Promise.all([
          db
            .select()
            .from(schema.modifierGroups)
            .where(inArray(schema.modifierGroups.id, modGroupIds)),
          db
            .select()
            .from(schema.modifiers)
            .where(inArray(schema.modifiers.groupId, modGroupIds)),
        ])
      : [[], []];

  const catMap = new Map(catRows.map((c) => [c.id, c]));
  const groupMap = new Map(modGroups.map((g) => [g.id, g]));

  return productRows.map((p) => {
    const cat = catMap.get(p.categoryId);
    const linkedGroupIds = pmgRows
      .filter((r) => r.productId === p.id)
      .map((r) => r.modifierGroupId);

    return {
      id: p.id,
      categoryId: p.categoryId,
      categoryName: cat?.name ?? null,
      prepStation: cat?.prepStation ?? "bar",
      sku: p.sku,
      name: p.name,
      description: p.description,
      price: fromCents(p.priceCents),
      costPrice: fromCents(p.costPriceCents),
      imageUrl: p.imageUrl,
      inStock: p.inStock,
      trackStock: p.trackStock,
      stockQty: p.stockQty,
      lowStockThreshold: p.lowStockThreshold,
      isActive: p.isActive,
      variants: variants
        .filter((v) => v.productId === p.id && v.isActive)
        .map((v) => ({
          id: v.id,
          name: v.name,
          price: fromCents(v.priceDeltaCents),
          skuSuffix: v.skuSuffix,
          isDefault: v.isDefault,
        })),
      modifierGroups: linkedGroupIds
        .map((gid) => {
          const g = groupMap.get(gid);
          if (!g) return null;
          return {
            id: g.id,
            name: g.name,
            selectionType: g.selectionType,
            isRequired: g.isRequired,
            minSelect: g.minSelect,
            maxSelect: g.maxSelect,
            modifiers: modItems
              .filter((m) => m.groupId === g.id && m.isAvailable)
              .map((m) => ({
                id: m.id,
                name: m.name,
                priceDelta: fromCents(m.priceDeltaCents),
              })),
          };
        })
        .filter(Boolean),
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  });
}

export default async (req: Request, context: Context) => {
  try {
    const pathname = new URL(req.url).pathname;
    const db = getDb();

    // Modifier groups sub-endpoints
    if (pathname.startsWith("/api/modifiers/groups")) {
      if (req.method === "GET") {
        await requireAuth(req, context);
        const groups = await db
          .select()
          .from(schema.modifierGroups)
          .orderBy(asc(schema.modifierGroups.id));
        const mods = await db
          .select()
          .from(schema.modifiers)
          .orderBy(asc(schema.modifiers.id));

        return jsonResponse({
          modifierGroups: groups.map((g) => ({
            ...g,
            modifiers: mods
              .filter((m) => m.groupId === g.id)
              .map((m) => ({
                id: m.id,
                name: m.name,
                priceDelta: fromCents(m.priceDeltaCents),
                isAvailable: m.isAvailable,
              })),
          })),
        });
      }

      if (req.method === "POST") {
        await requireAuth(req, context, ["admin"]);
        const body = await parseJsonBody(req, modifierGroupSchema);
        const created = await db.transaction(async (tx) => {
          const [group] = await tx
            .insert(schema.modifierGroups)
            .values({
              name: body.name,
              selectionType: body.selectionType,
              isRequired: body.isRequired,
              minSelect: body.minSelect,
              maxSelect: body.maxSelect,
            })
            .returning();

          if (body.modifiers.length > 0) {
            await tx.insert(schema.modifiers).values(
              body.modifiers.map((m) => ({
                groupId: group.id,
                name: m.name,
                priceDeltaCents: toCents(m.priceDelta),
                isAvailable: m.isAvailable,
              }))
            );
          }
          return group;
        });
        return jsonResponse({ modifierGroup: created }, 201);
      }
    }

    const segments = getPathSegments(req, "/api/products");

    if (segments.length === 0 && req.method === "GET") {
      await requireAuth(req, context);
      const sp = getSearchParams(req);
      const search = sp.get("search")?.trim();
      const categoryId = sp.get("categoryId");
      const inStockOnly = sp.get("inStock") === "true";

      const conditions = [eq(schema.products.isActive, true)];
      if (categoryId) {
        const cid = Number(categoryId);
        if (Number.isInteger(cid) && cid > 0) {
          conditions.push(eq(schema.products.categoryId, cid));
        }
      }
      if (inStockOnly) {
        conditions.push(eq(schema.products.inStock, true));
      }
      if (search) {
        conditions.push(
          or(
            ilike(schema.products.name, `%${search}%`),
            ilike(schema.products.description, `%${search}%`)
          )!
        );
      }

      const rows = await db
        .select()
        .from(schema.products)
        .where(and(...conditions))
        .orderBy(asc(schema.products.id));

      return jsonResponse({ products: await hydrateProducts(rows) });
    }

    if (segments.length === 1 && req.method === "GET") {
      await requireAuth(req, context);
      const id = Number(segments[0]);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, "INVALID_ID", "Invalid product ID");
      }
      const rows = await db
        .select()
        .from(schema.products)
        .where(eq(schema.products.id, id))
        .limit(1);
      if (!rows[0]) throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
      const hydrated = await hydrateProducts(rows);
      return jsonResponse({ product: hydrated[0] });
    }

    // Write endpoints require Admin
    const admin = await requireAuth(req, context, ["admin"]);

    if (segments.length === 0 && req.method === "POST") {
      const body = await parseJsonBody(req, productCreateSchema);
      const createdId = await db.transaction(async (tx) => {
        const [product] = await tx
          .insert(schema.products)
          .values({
            categoryId: body.categoryId,
            sku: body.sku ?? null,
            name: body.name,
            description: body.description,
            priceCents: toCents(body.price),
            costPriceCents: toCents(body.costPrice),
            imageUrl: body.imageUrl ?? null,
            inStock: body.inStock,
            trackStock: body.trackStock,
            stockQty: body.stockQty,
            lowStockThreshold: body.lowStockThreshold,
          })
          .returning();

        if (body.variants.length > 0) {
          await tx.insert(schema.productVariants).values(
            body.variants.map((v) => ({
              productId: product.id,
              name: v.name,
              priceDeltaCents: toCents(v.price),
              skuSuffix: v.skuSuffix ?? null,
              isDefault: v.isDefault,
            }))
          );
        }

        if (body.modifierGroupIds.length > 0) {
          await tx.insert(schema.productModifierGroups).values(
            body.modifierGroupIds.map((gid, idx) => ({
              productId: product.id,
              modifierGroupId: gid,
              sortOrder: idx + 1,
            }))
          );
        }
        return product.id;
      });

      await recordAuditLog({
        userId: admin.id,
        action: "product.created",
        entityType: "product",
        entityId: createdId,
        details: { name: body.name, price: body.price },
      });

      const [row] = await db
        .select()
        .from(schema.products)
        .where(eq(schema.products.id, createdId));
      const [hydrated] = await hydrateProducts([row]);
      return jsonResponse({ product: hydrated }, 201);
    }

    if (segments.length === 1) {
      const id = Number(segments[0]);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, "INVALID_ID", "Invalid product ID");
      }

      if (req.method === "PATCH" || req.method === "PUT") {
        const body = await parseJsonBody(req, productUpdateSchema);
        await db.transaction(async (tx) => {
          const updates: Partial<typeof schema.products.$inferInsert> = {
            updatedAt: new Date(),
          };
          if (body.categoryId !== undefined) updates.categoryId = body.categoryId;
          if (body.sku !== undefined) updates.sku = body.sku;
          if (body.name !== undefined) updates.name = body.name;
          if (body.description !== undefined) updates.description = body.description;
          if (body.price !== undefined) updates.priceCents = toCents(body.price);
          if (body.costPrice !== undefined) {
            updates.costPriceCents = toCents(body.costPrice);
          }
          if (body.imageUrl !== undefined) updates.imageUrl = body.imageUrl;
          if (body.inStock !== undefined) updates.inStock = body.inStock;
          if (body.trackStock !== undefined) updates.trackStock = body.trackStock;
          if (body.stockQty !== undefined) updates.stockQty = body.stockQty;
          if (body.lowStockThreshold !== undefined) {
            updates.lowStockThreshold = body.lowStockThreshold;
          }

          const [updated] = await tx
            .update(schema.products)
            .set(updates)
            .where(eq(schema.products.id, id))
            .returning();
          if (!updated) throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");

          if (body.variants !== undefined) {
            await tx
              .update(schema.productVariants)
              .set({ isActive: false })
              .where(eq(schema.productVariants.productId, id));

            if (body.variants.length > 0) {
              await tx.insert(schema.productVariants).values(
                body.variants.map((v) => ({
                  productId: id,
                  name: v.name,
                  priceDeltaCents: toCents(v.price),
                  skuSuffix: v.skuSuffix ?? null,
                  isDefault: v.isDefault,
                  isActive: true,
                }))
              );
            }
          }

          if (body.modifierGroupIds !== undefined) {
            await tx
              .delete(schema.productModifierGroups)
              .where(eq(schema.productModifierGroups.productId, id));

            if (body.modifierGroupIds.length > 0) {
              await tx.insert(schema.productModifierGroups).values(
                body.modifierGroupIds.map((gid, idx) => ({
                  productId: id,
                  modifierGroupId: gid,
                  sortOrder: idx + 1,
                }))
              );
            }
          }
        });

        const [row] = await db
          .select()
          .from(schema.products)
          .where(eq(schema.products.id, id));
        const [hydrated] = await hydrateProducts([row]);
        return jsonResponse({ product: hydrated });
      }

      if (req.method === "DELETE") {
        // Soft-delete preserves historical order item references cleanly
        const [deleted] = await db
          .update(schema.products)
          .set({ isActive: false, updatedAt: new Date() })
          .where(eq(schema.products.id, id))
          .returning();
        if (!deleted) throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");

        await recordAuditLog({
          userId: admin.id,
          action: "product.deactivated",
          entityType: "product",
          entityId: id,
        });

        return jsonResponse({ success: true });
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
  path: ["/api/products", "/api/products/:id", "/api/modifiers/groups"],
  method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
};
