import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { and, eq, gt } from "drizzle-orm";
import type { Context } from "@netlify/functions";
import { getDb, schema } from "../db/index.js";
import { getJwtSecret } from "./env.js";
import { AppError } from "./http.js";

export type UserRole = "admin" | "cashier" | "waiter" | "kitchen";

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  avatar: string | null;
  sessionId: string;
}

export const SESSION_COOKIE_NAME = "cafepos_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export async function verifyPassword(
  plain: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function createUserSession(user: {
  id: number;
  role: UserRole;
  email: string;
}): Promise<{ token: string; expiresAt: Date; sessionId: string }> {
  const db = getDb();
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const token = await new SignJWT({
    sub: String(user.id),
    sid: sessionId,
    role: user.role,
    email: user.email,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(getJwtSecret());

  await db.insert(schema.sessions).values({
    id: sessionId,
    userId: user.id,
    tokenHash: hashToken(token),
    expiresAt,
  });

  return { token, expiresAt, sessionId };
}

export function extractToken(req: Request, context?: Context): string | null {
  const authHeader = req.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookieFromCtx = context?.cookies?.get(SESSION_COOKIE_NAME);
  if (cookieFromCtx) return cookieFromCtx;

  const cookieHeader = req.headers.get("cookie");
  if (cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const [name, ...rest] = part.trim().split("=");
      if (name === SESSION_COOKIE_NAME) {
        return decodeURIComponent(rest.join("="));
      }
    }
  }

  return null;
}

export async function authenticateRequest(
  req: Request,
  context?: Context
): Promise<AuthUser> {
  const token = extractToken(req, context);
  if (!token) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
  }

  let payload: { sub?: string; sid?: string };
  try {
    const verified = await jwtVerify(token, getJwtSecret());
    payload = verified.payload as { sub?: string; sid?: string };
  } catch {
    throw new AppError(401, "INVALID_TOKEN", "Invalid or expired session token");
  }

  if (!payload.sub || !payload.sid) {
    throw new AppError(401, "INVALID_TOKEN", "Malformed authentication token");
  }

  const db = getDb();
  const tokenHash = hashToken(token);
  const now = new Date();

  const rows = await db
    .select({
      userId: schema.users.id,
      name: schema.users.name,
      email: schema.users.email,
      role: schema.users.role,
      avatar: schema.users.avatar,
      isActive: schema.users.isActive,
      sessionId: schema.sessions.id,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.sessions.userId, schema.users.id))
    .where(
      and(
        eq(schema.sessions.id, payload.sid),
        eq(schema.sessions.tokenHash, tokenHash),
        gt(schema.sessions.expiresAt, now)
      )
    )
    .limit(1);

  const row = rows[0];
  if (!row || !row.isActive) {
    throw new AppError(
      401,
      "SESSION_REVOKED",
      "Session expired or user account is inactive"
    );
  }

  return {
    id: row.userId,
    name: row.name,
    email: row.email,
    role: row.role,
    avatar: row.avatar,
    sessionId: row.sessionId,
  };
}

export async function requireAuth(
  req: Request,
  context?: Context,
  allowedRoles?: UserRole[]
): Promise<AuthUser> {
  const user = await authenticateRequest(req, context);
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    throw new AppError(
      403,
      "FORBIDDEN",
      `Role '${user.role}' is not permitted to perform this action`
    );
  }
  return user;
}

export async function revokeSession(sessionId: string): Promise<void> {
  const db = getDb();
  await db.delete(schema.sessions).where(eq(schema.sessions.id, sessionId));
}

export async function recordAuditLog(params: {
  userId?: number | null;
  action: string;
  entityType: string;
  entityId: string | number;
  details?: Record<string, unknown>;
  ipAddress?: string | null;
}): Promise<void> {
  const db = getDb();
  await db.insert(schema.auditLogs).values({
    userId: params.userId ?? null,
    action: params.action,
    entityType: params.entityType,
    entityId: String(params.entityId),
    details: params.details ?? null,
    ipAddress: params.ipAddress ?? null,
  });
}
