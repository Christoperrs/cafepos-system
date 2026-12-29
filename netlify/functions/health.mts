import type { Config, Context } from "@netlify/functions";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { errorResponse, jsonResponse } from "../../server/http.js";

export default async (req: Request, _context: Context) => {
  if (req.method !== "GET") {
    return jsonResponse({ error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" } }, 405);
  }
  try {
    const db = getDb();
    await db.execute(sql`SELECT 1`);
    return jsonResponse({
      status: "ok",
      service: "cafepos-backend",
      database: "connected",
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: "/api/health",
  method: ["GET"],
};
