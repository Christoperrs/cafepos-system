import type { Config, Context } from "@netlify/functions";
import { asc, eq, ilike, or } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../../db/index.js";
import {
  hashPassword,
  recordAuditLog,
  requireAuth,
} from "../../server/auth.js";
import {
  AppError,
  errorResponse,
  getPathSegments,
  getSearchParams,
  jsonResponse,
  parseJsonBody,
} from "../../server/http.js";

const createUserSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email(),
  password: z.string().min(6).max(100),
  pinCode: z.string().min(4).max(8).optional().nullable(),
  role: z.enum(["admin", "cashier", "waiter", "kitchen"]).default("cashier"),
  avatar: z.string().url().optional().nullable(),
});

const updateUserSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  email: z.string().trim().email().optional(),
  password: z.string().min(6).max(100).optional(),
  pinCode: z.string().min(4).max(8).optional().nullable(),
  role: z.enum(["admin", "cashier", "waiter", "kitchen"]).optional(),
  avatar: z.string().url().optional().nullable(),
  isActive: z.boolean().optional(),
});

function serializeUser(u: typeof schema.users.$inferSelect) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    avatar: u.avatar,
    isActive: u.isActive,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

export default async (req: Request, context: Context) => {
  try {
    const admin = await requireAuth(req, context, ["admin"]);
    const segments = getPathSegments(req, "/api/users");
    const db = getDb();

    if (segments.length === 0) {
      if (req.method === "GET") {
        const search = getSearchParams(req).get("search")?.trim();
        const rows = search
          ? await db
              .select()
              .from(schema.users)
              .where(
                or(
                  ilike(schema.users.name, `%${search}%`),
                  ilike(schema.users.email, `%${search}%`)
                )
              )
              .orderBy(asc(schema.users.id))
          : await db.select().from(schema.users).orderBy(asc(schema.users.id));

        return jsonResponse({ users: rows.map(serializeUser) });
      }

      if (req.method === "POST") {
        const body = await parseJsonBody(req, createUserSchema);
        const [created] = await db
          .insert(schema.users)
          .values({
            name: body.name,
            email: body.email.toLowerCase(),
            passwordHash: await hashPassword(body.password),
            pinCodeHash: body.pinCode ? await hashPassword(body.pinCode) : null,
            role: body.role,
            avatar: body.avatar ?? null,
          })
          .returning();

        await recordAuditLog({
          userId: admin.id,
          action: "user.created",
          entityType: "user",
          entityId: created.id,
          details: { role: created.role, email: created.email },
        });

        return jsonResponse({ user: serializeUser(created) }, 201);
      }
    }

    if (segments.length === 1) {
      const id = Number(segments[0]);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, "INVALID_ID", "Invalid user ID");
      }

      if (req.method === "PATCH" || req.method === "PUT") {
        const body = await parseJsonBody(req, updateUserSchema);
        const updates: Partial<typeof schema.users.$inferInsert> = {
          updatedAt: new Date(),
        };
        if (body.name !== undefined) updates.name = body.name;
        if (body.email !== undefined) updates.email = body.email.toLowerCase();
        if (body.password !== undefined) {
          updates.passwordHash = await hashPassword(body.password);
        }
        if (body.pinCode !== undefined) {
          updates.pinCodeHash = body.pinCode
            ? await hashPassword(body.pinCode)
            : null;
        }
        if (body.role !== undefined) {
          if (id === admin.id && body.role !== "admin") {
            throw new AppError(
              400,
              "CANNOT_DEMOTE_SELF",
              "Cannot remove your own admin role"
            );
          }
          updates.role = body.role;
        }
        if (body.avatar !== undefined) updates.avatar = body.avatar;
        if (body.isActive !== undefined) {
          if (id === admin.id && !body.isActive) {
            throw new AppError(
              400,
              "CANNOT_DEACTIVATE_SELF",
              "Cannot deactivate your own account"
            );
          }
          updates.isActive = body.isActive;
        }

        const [updated] = await db
          .update(schema.users)
          .set(updates)
          .where(eq(schema.users.id, id))
          .returning();

        if (!updated) throw new AppError(404, "USER_NOT_FOUND", "User not found");

        await recordAuditLog({
          userId: admin.id,
          action: "user.updated",
          entityType: "user",
          entityId: updated.id,
          details: { role: updated.role, isActive: updated.isActive },
        });

        return jsonResponse({ user: serializeUser(updated) });
      }

      if (req.method === "DELETE") {
        if (id === admin.id) {
          throw new AppError(
            400,
            "CANNOT_DELETE_SELF",
            "You cannot delete your own user account"
          );
        }
        const [deleted] = await db
          .delete(schema.users)
          .where(eq(schema.users.id, id))
          .returning();

        if (!deleted) throw new AppError(404, "USER_NOT_FOUND", "User not found");

        await recordAuditLog({
          userId: admin.id,
          action: "user.deleted",
          entityType: "user",
          entityId: deleted.id,
          details: { email: deleted.email },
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
  path: ["/api/users", "/api/users/:id"],
  method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
};
