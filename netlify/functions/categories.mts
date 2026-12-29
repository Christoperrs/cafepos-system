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

const categorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  icon: z.string().trim().min(1).max(50).default("coffee"),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex code")
    .default("#e57373"),
  prepStation: z.enum(["bar", "kitchen", "pastry"]).default("bar"),
  sortOrder: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
});

export default async (req: Request, context: Context) => {
  try {
    const segments = getPathSegments(req, "/api/categories");
    const db = getDb();

    if (segments.length === 0 && req.method === "GET") {
      await requireAuth(req, context);
      const rows = await db
        .select()
        .from(schema.categories)
        .orderBy(asc(schema.categories.sortOrder), asc(schema.categories.id));
      return jsonResponse({ categories: rows });
    }

    const admin = await requireAuth(req, context, ["admin"]);

    if (segments.length === 0 && req.method === "POST") {
      const body = await parseJsonBody(req, categorySchema);
      const [created] = await db
        .insert(schema.categories)
        .values(body)
        .returning();

      await recordAuditLog({
        userId: admin.id,
        action: "category.created",
        entityType: "category",
        entityId: created.id,
        details: { name: created.name },
      });

      return jsonResponse({ category: created }, 201);
    }

    if (segments.length === 1) {
      const id = Number(segments[0]);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, "INVALID_ID", "Invalid category ID");
      }

      if (req.method === "PATCH" || req.method === "PUT") {
        const body = await parseJsonBody(req, categorySchema.partial());
        const [updated] = await db
          .update(schema.categories)
          .set({ ...body, updatedAt: new Date() })
          .where(eq(schema.categories.id, id))
          .returning();

        if (!updated) {
          throw new AppError(404, "CATEGORY_NOT_FOUND", "Category not found");
        }
        return jsonResponse({ category: updated });
      }

      if (req.method === "DELETE") {
        const [deleted] = await db
          .delete(schema.categories)
          .where(eq(schema.categories.id, id))
          .returning();
        if (!deleted) {
          throw new AppError(404, "CATEGORY_NOT_FOUND", "Category not found");
        }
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
  path: ["/api/categories", "/api/categories/:id"],
  method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
};
