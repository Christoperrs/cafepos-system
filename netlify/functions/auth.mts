import type { Config, Context } from "@netlify/functions";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../../db/index.js";
import {
  SESSION_COOKIE_NAME,
  authenticateRequest,
  createUserSession,
  recordAuditLog,
  revokeSession,
  verifyPassword,
} from "../../server/auth.js";
import {
  AppError,
  errorResponse,
  getPathSegments,
  jsonResponse,
  parseJsonBody,
} from "../../server/http.js";

const loginSchema = z
  .object({
    email: z.string().email().optional(),
    password: z.string().min(1).optional(),
    pinCode: z.string().min(4).max(8).optional(),
  })
  .refine(
    (d) => (d.email && d.password) || d.pinCode,
    "Provide either email + password or pinCode"
  );

export default async (req: Request, context: Context) => {
  try {
    const segments = getPathSegments(req, "/api/auth");
    const action = segments[0] ?? "";
    const db = getDb();

    if (action === "login" && req.method === "POST") {
      const body = await parseJsonBody(req, loginSchema);
      let matchedUser: typeof schema.users.$inferSelect | undefined;

      if (body.email && body.password) {
        const [user] = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.email, body.email.trim().toLowerCase()))
          .limit(1);

        if (!user || !user.isActive) {
          throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
        }
        const ok = await verifyPassword(body.password, user.passwordHash);
        if (!ok) {
          throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
        }
        matchedUser = user;
      } else if (body.pinCode) {
        const activeUsers = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.isActive, true));
        for (const u of activeUsers) {
          if (u.pinCodeHash && (await verifyPassword(body.pinCode, u.pinCodeHash))) {
            matchedUser = u;
            break;
          }
        }
        if (!matchedUser) {
          throw new AppError(401, "INVALID_PIN", "Invalid staff PIN code");
        }
      }

      if (!matchedUser) {
        throw new AppError(401, "INVALID_CREDENTIALS", "Authentication failed");
      }

      const { token, expiresAt } = await createUserSession({
        id: matchedUser.id,
        role: matchedUser.role,
        email: matchedUser.email,
      });

      context.cookies?.set({
        name: SESSION_COOKIE_NAME,
        value: token,
        httpOnly: true,
        sameSite: "Lax",
        path: "/",
        expires: expiresAt,
      });

      await recordAuditLog({
        userId: matchedUser.id,
        action: "auth.login",
        entityType: "user",
        entityId: matchedUser.id,
        ipAddress: context.ip ?? null,
      });

      return jsonResponse({
        token,
        expiresAt: expiresAt.toISOString(),
        user: {
          id: matchedUser.id,
          name: matchedUser.name,
          email: matchedUser.email,
          role: matchedUser.role,
          avatar: matchedUser.avatar,
        },
      });
    }

    if (action === "logout" && req.method === "POST") {
      const authUser = await authenticateRequest(req, context);
      await revokeSession(authUser.sessionId);
      context.cookies?.delete(SESSION_COOKIE_NAME);
      await recordAuditLog({
        userId: authUser.id,
        action: "auth.logout",
        entityType: "user",
        entityId: authUser.id,
        ipAddress: context.ip ?? null,
      });
      return jsonResponse({ success: true });
    }

    if (action === "me" && req.method === "GET") {
      const authUser = await authenticateRequest(req, context);
      return jsonResponse({
        user: {
          id: authUser.id,
          name: authUser.name,
          email: authUser.email,
          role: authUser.role,
          avatar: authUser.avatar,
        },
      });
    }

    return jsonResponse(
      { error: { code: "NOT_FOUND", message: "Auth endpoint not found" } },
      404
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: ["/api/auth/login", "/api/auth/logout", "/api/auth/me"],
  method: ["GET", "POST"],
};
