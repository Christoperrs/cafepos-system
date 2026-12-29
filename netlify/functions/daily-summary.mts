import type { Config } from "@netlify/functions";
import { and, eq, gte, ne } from "drizzle-orm";
import { getDb, schema } from "../../db/index.js";
import { fromCents } from "../../server/money.js";

export default async (req: Request) => {
  const payload = await req.json().catch(() => ({}));
  const db = getDb();

  const [settings] = await db
    .select()
    .from(schema.storeSettings)
    .where(eq(schema.storeSettings.id, 1))
    .limit(1);

  if (!settings || !settings.notifyDailyReports) {
    return;
  }

  const now = new Date();
  const startOfDay = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0)
  );

  const todaysOrders = await db
    .select()
    .from(schema.orders)
    .where(
      and(
        gte(schema.orders.createdAt, startOfDay),
        ne(schema.orders.status, "cancelled")
      )
    );

  const totalCents = todaysOrders
    .filter((o) => o.paymentStatus === "paid")
    .reduce((sum, o) => sum + o.totalCents, 0);

  await db.insert(schema.notifications).values({
    type: "daily_report",
    title: `Daily Summary (${startOfDay.toISOString().slice(0, 10)})`,
    message: `Total Orders: ${todaysOrders.length}, Paid Revenue: ${fromCents(totalCents)} ${settings.currency}.`,
    targetRole: "admin",
    referenceType: "daily_report",
  });

  console.log("Daily summary generated. Next run:", payload.next_run ?? "scheduled");
};

export const config: Config = {
  // 23:00 UTC daily (e.g. 6:00 PM EST / 06:00 AM WIB next day)
  schedule: "0 23 * * *",
};
