import type { Config, Context } from "@netlify/functions";
import { and, desc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { getDb, schema } from "../../db/index.js";
import { requireAuth } from "../../server/auth.js";
import { errorResponse, getSearchParams, jsonResponse } from "../../server/http.js";
import { fromCents } from "../../server/money.js";

function csvCell(val: string | number): string {
  const s = String(val);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export default async (req: Request, context: Context) => {
  try {
    const pathname = new URL(req.url).pathname;
    const db = getDb();

    // GET /api/reports/dashboard
    if (pathname === "/api/reports/dashboard" && req.method === "GET") {
      await requireAuth(req, context, ["admin", "cashier", "waiter"]);

      const now = new Date();
      const startOfToday = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0)
      );
      const sevenDaysAgo = new Date(startOfToday);
      sevenDaysAgo.setUTCDate(sevenDaysAgo.getUTCDate() - 6);
      const sixMonthsAgo = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1)
      );

      const recentOrders = await db
        .select()
        .from(schema.orders)
        .where(gte(schema.orders.createdAt, sixMonthsAgo))
        .orderBy(desc(schema.orders.createdAt));

      const todayOrders = recentOrders.filter(
        (o) => o.createdAt >= startOfToday
      );
      const activeToday = todayOrders.filter((o) => o.status !== "cancelled");

      const todaysRevenueCents = activeToday
        .filter((o) => o.paymentStatus === "paid")
        .reduce((s, o) => s + o.totalCents, 0);
      const pendingOrders = todayOrders.filter((o) =>
        ["pending", "preparing", "ready", "served"].includes(o.status)
      ).length;
      const completedOrders = todayOrders.filter(
        (o) => o.status === "completed"
      ).length;

      // Weekly sales (last 7 days)
      const weeklyMap = new Map<string, number>();
      for (let i = 0; i < 7; i++) {
        const d = new Date(sevenDaysAgo);
        d.setUTCDate(d.getUTCDate() + i);
        weeklyMap.set(d.toISOString().slice(0, 10), 0);
      }
      for (const o of recentOrders) {
        if (o.status === "cancelled" || o.paymentStatus !== "paid") continue;
        const key = o.createdAt.toISOString().slice(0, 10);
        if (weeklyMap.has(key)) {
          weeklyMap.set(key, (weeklyMap.get(key) ?? 0) + o.totalCents);
        }
      }

      // Monthly revenue trend
      const monthlyMap = new Map<string, number>();
      for (const o of recentOrders) {
        if (o.status === "cancelled" || o.paymentStatus !== "paid") continue;
        const key = o.createdAt.toISOString().slice(0, 7);
        monthlyMap.set(key, (monthlyMap.get(key) ?? 0) + o.totalCents);
      }

      // Sales by category (for non-cancelled orders in last 30 days)
      const thirtyDaysAgo = new Date(startOfToday);
      thirtyDaysAgo.setUTCDate(thirtyDaysAgo.getUTCDate() - 30);
      const last30Ids = recentOrders
        .filter((o) => o.createdAt >= thirtyDaysAgo && o.status !== "cancelled")
        .map((o) => o.id);

      const salesByCategory: Array<{ category: string; revenue: number }> = [];
      if (last30Ids.length > 0) {
        const items = await db
          .select({
            lineTotalCents: schema.orderItems.lineTotalCents,
            categoryName: schema.categories.name,
          })
          .from(schema.orderItems)
          .leftJoin(
            schema.products,
            eq(schema.orderItems.productId, schema.products.id)
          )
          .leftJoin(
            schema.categories,
            eq(schema.products.categoryId, schema.categories.id)
          )
          .where(inArray(schema.orderItems.orderId, last30Ids));

        const catTotals = new Map<string, number>();
        for (const it of items) {
          const catName = it.categoryName ?? "Uncategorized";
          catTotals.set(
            catName,
            (catTotals.get(catName) ?? 0) + it.lineTotalCents
          );
        }
        for (const [category, cents] of catTotals.entries()) {
          salesByCategory.push({ category, revenue: fromCents(cents) });
        }
      }

      return jsonResponse({
        kpis: {
          todaysRevenue: fromCents(todaysRevenueCents),
          todaysOrders: todayOrders.length,
          pendingOrders,
          completedOrders,
        },
        weeklySales: Array.from(weeklyMap.entries()).map(([date, cents]) => ({
          date,
          revenue: fromCents(cents),
        })),
        revenueTrend: Array.from(monthlyMap.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([month, cents]) => ({
            month,
            revenue: fromCents(cents),
          })),
        salesByCategory,
        recentOrders: todayOrders.slice(0, 10).map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          customer:
            o.customerName ??
            (o.tableNumber ? `Table ${o.tableNumber}` : o.orderType),
          status: o.status,
          paymentStatus: o.paymentStatus,
          total: fromCents(o.totalCents),
          createdAt: o.createdAt,
        })),
      });
    }

    // GET /api/reports/sales?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&format=json|csv
    if (pathname === "/api/reports/sales" && req.method === "GET") {
      await requireAuth(req, context, ["admin"]);
      const sp = getSearchParams(req);

      const now = new Date();
      const defaultEnd = now.toISOString().slice(0, 10);
      const startTmp = new Date(now);
      startTmp.setUTCDate(startTmp.getUTCDate() - 6);
      const defaultStart = startTmp.toISOString().slice(0, 10);

      const startStr = sp.get("startDate") ?? defaultStart;
      const endStr = sp.get("endDate") ?? defaultEnd;
      const format = sp.get("format") ?? "json";

      const startDate = new Date(`${startStr}T00:00:00.000Z`);
      const endDate = new Date(`${endStr}T23:59:59.999Z`);

      const ordersInPeriod = await db
        .select()
        .from(schema.orders)
        .where(
          and(
            gte(schema.orders.createdAt, startDate),
            lte(schema.orders.createdAt, endDate),
            ne(schema.orders.status, "cancelled")
          )
        )
        .orderBy(desc(schema.orders.createdAt));

      const totalRevenueCents = ordersInPeriod.reduce(
        (s, o) => s + o.totalCents,
        0
      );
      const totalDiscountCents = ordersInPeriod.reduce(
        (s, o) => s + o.discountCents,
        0
      );
      const totalTaxCents = ordersInPeriod.reduce((s, o) => s + o.taxCents, 0);
      const totalOrders = ordersInPeriod.length;
      const avgOrderCents =
        totalOrders > 0 ? Math.round(totalRevenueCents / totalOrders) : 0;

      const dailyMap = new Map<string, number>();
      for (const o of ordersInPeriod) {
        const day = o.createdAt.toISOString().slice(0, 10);
        dailyMap.set(day, (dailyMap.get(day) ?? 0) + o.totalCents);
      }

      const orderIds = ordersInPeriod.map((o) => o.id);
      const categoryAgg = new Map<string, number>();
      const productAgg = new Map<
        string,
        { unitsSold: number; revenueCents: number }
      >();
      const paymentAgg = new Map<string, number>();

      if (orderIds.length > 0) {
        const [items, orderPayments] = await Promise.all([
          db
            .select({
              productName: schema.orderItems.productName,
              quantity: schema.orderItems.quantity,
              lineTotalCents: schema.orderItems.lineTotalCents,
              categoryName: schema.categories.name,
            })
            .from(schema.orderItems)
            .leftJoin(
              schema.products,
              eq(schema.orderItems.productId, schema.products.id)
            )
            .leftJoin(
              schema.categories,
              eq(schema.products.categoryId, schema.categories.id)
            )
            .where(inArray(schema.orderItems.orderId, orderIds)),
          db
            .select()
            .from(schema.payments)
            .where(
              and(
                inArray(schema.payments.orderId, orderIds),
                eq(schema.payments.status, "completed")
              )
            ),
        ]);

        for (const it of items) {
          const cat = it.categoryName ?? "Uncategorized";
          categoryAgg.set(cat, (categoryAgg.get(cat) ?? 0) + it.lineTotalCents);

          const prev = productAgg.get(it.productName) ?? {
            unitsSold: 0,
            revenueCents: 0,
          };
          productAgg.set(it.productName, {
            unitsSold: prev.unitsSold + it.quantity,
            revenueCents: prev.revenueCents + it.lineTotalCents,
          });
        }

        for (const p of orderPayments) {
          paymentAgg.set(
            p.method,
            (paymentAgg.get(p.method) ?? 0) + p.amountCents
          );
        }
      }

      const categoryPerformance = Array.from(categoryAgg.entries())
        .map(([category, cents]) => ({ category, revenue: fromCents(cents) }))
        .sort((a, b) => b.revenue - a.revenue);

      const topProducts = Array.from(productAgg.entries())
        .map(([product, stats]) => ({
          product,
          unitsSold: stats.unitsSold,
          revenue: fromCents(stats.revenueCents),
        }))
        .sort((a, b) => b.unitsSold - a.unitsSold);

      const paymentBreakdown = Array.from(paymentAgg.entries()).map(
        ([method, cents]) => ({
          method,
          amount: fromCents(cents),
        })
      );

      if (format === "csv") {
        const lines: string[] = [
          `Report Period,${csvCell(`${startStr} to ${endStr}`)}`,
          `Total Revenue,${fromCents(totalRevenueCents).toFixed(2)}`,
          `Total Tax,${fromCents(totalTaxCents).toFixed(2)}`,
          `Total Discounts,${fromCents(totalDiscountCents).toFixed(2)}`,
          `Total Orders,${totalOrders}`,
          `Average Order Value,${fromCents(avgOrderCents).toFixed(2)}`,
          "",
          "Sales by Category",
          "Category,Revenue",
          ...categoryPerformance.map(
            (c) => `${csvCell(c.category)},${c.revenue.toFixed(2)}`
          ),
          "",
          "Sales by Product",
          "Product,Units Sold,Revenue",
          ...topProducts.map(
            (p) =>
              `${csvCell(p.product)},${p.unitsSold},${p.revenue.toFixed(2)}`
          ),
        ];

        return new Response(lines.join("\n"), {
          status: 200,
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="sales-report-${startStr}-to-${endStr}.csv"`,
            "cache-control": "no-store",
          },
        });
      }

      return jsonResponse({
        period: { startDate: startStr, endDate: endStr },
        kpis: {
          totalRevenue: fromCents(totalRevenueCents),
          totalTax: fromCents(totalTaxCents),
          totalDiscounts: fromCents(totalDiscountCents),
          totalOrders,
          averageOrder: fromCents(avgOrderCents),
        },
        dailyRevenue: Array.from(dailyMap.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, cents]) => ({ date, revenue: fromCents(cents) })),
        categoryPerformance,
        topProducts,
        paymentBreakdown,
      });
    }

    // GET /api/reports/audit-logs
    if (pathname === "/api/reports/audit-logs" && req.method === "GET") {
      await requireAuth(req, context, ["admin"]);
      const logs = await db
        .select()
        .from(schema.auditLogs)
        .orderBy(desc(schema.auditLogs.createdAt))
        .limit(100);
      return jsonResponse({ auditLogs: logs });
    }

    return jsonResponse(
      { error: { code: "NOT_FOUND", message: "Report endpoint not found" } },
      404
    );
  } catch (err) {
    return errorResponse(err);
  }
};

export const config: Config = {
  path: [
    "/api/reports/dashboard",
    "/api/reports/sales",
    "/api/reports/audit-logs",
  ],
  method: ["GET"],
};
