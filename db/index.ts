import { drizzle } from "drizzle-orm/netlify-db";
import * as schema from "./schema.js";

function createDb() {
  return drizzle({ schema });
}

export type DbInstance = ReturnType<typeof createDb>;

let cachedDb: DbInstance | undefined;

/**
 * Returns a module-scoped Drizzle database client connected to Netlify Database.
 * Instantiated once per runtime instance to avoid exhausting Postgres connections.
 */
export function getDb(): DbInstance {
  if (!cachedDb) {
    cachedDb = createDb();
  }
  return cachedDb;
}

/**
 * Allows test suites to gracefully close and reset the cached client.
 */
export async function closeDb(): Promise<void> {
  if (!cachedDb) return;
  const client = cachedDb.$client as {
    end?: () => Promise<void>;
    pool?: { end?: () => Promise<void> };
  };
  if (typeof client?.end === "function") {
    await client.end();
  } else if (typeof client?.pool?.end === "function") {
    await client.pool.end();
  }
  cachedDb = undefined;
}

export function resetDbCache(): void {
  cachedDb = undefined;
}

export { schema };
