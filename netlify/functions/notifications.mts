import type { Config, Context } from "@netlify/functions";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { getDb, schema } from "../../db/index.js";
import { requireAuth } from "../../server/auth.js";
import { AppError, errorResponse, getPathSegments, getSearchParams, jsonResponse } from "../../server/http.js";

export default async (req: Request, context: Context) => {
  try {
    const user = await requireAuth(req, context);
    const segments = getPathSegments(req, "/api/notifications");
    const db = getDb();

    if (segments.length === 0 && req.method === "GET") {
      const unreadOnly = getSearchParams(req).get("unreadOnly") === "true";
      const roleCondition = or(
        isNull(schema.notifications.targetRole),
        eq(schema.notifications.targetRole, user.role)
      );

      const conditions =
        user.role === "admin"
          ? unreadOnly
            ? [eq(schema.notifications.isRead, false)]
            : []
          : unreadOnly
          ? [roleCondition!, eq(schema.notifications.isRead, false)]
          : [roleCondition!];

      const rows =
        conditions.length > 0
          ? await db
              .select()
              .from(schema.notifications)
              .where(and(...conditions))
              .orderBy(desc(schema.notifications.createdAt))
              .limit(50)
          : await db
              .select()
              .from(schema.notifications)
              .orderBy(desc(schema.notifications.createdAt))
              .limit(50);

      const unreadCount = rows.filter((r) => !r.isRead).length;
      return jsonResponse({ notifications: rows, unreadCount });
    }

    if (segments[0] === "read-all" && req.method === "POST") {
      await db
        .update(schema.notifications)
        .set({ isRead: true })
        .where(eq(schema.notifications.isRead, false));
      return jsonResponse({ success: true });
    }

    if (segments.length === 2 && segments[1] === "read" && req.method === "PATCH") {
      const id = Number(segments[0]);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, "INVALID_ID", "Invalid notification ID");
      }
      const [updated] = await db
        .update(schema.notifications)
        .set({ isRead: true })
        .where(eq(schema.notifications.id, id))
        .returning();
      if (!updated) {
        throw new AppError(404, "NOT_FOUND", "Notification not found");
      }
      return jsonResponse({ notification: updated });
    }

    return jsonResponse(
      { error: { code: "NOT_FOUND", message: "Notification endpoint not found" } },
      404
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: [
    "/api/notifications",
    "/api/notifications/read-all",
    "/api/notifications/:id/read",
  ],
  method: ["GET", "POST", "PATCH"],
};
