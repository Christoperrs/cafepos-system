import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NetlifyDB } from "@netlify/database-dev";
import type { Context } from "@netlify/functions";
import { closeDb, resetDbCache } from "../db/index.js";

import healthHandler from "../netlify/functions/health.mts";
import authHandler from "../netlify/functions/auth.mts";
import productsHandler from "../netlify/functions/products.mts";
import shiftsHandler from "../netlify/functions/shifts.mts";
import ordersHandler from "../netlify/functions/orders.mts";
import kitchenHandler from "../netlify/functions/kitchen.mts";
import tablesHandler from "../netlify/functions/tables.mts";
import inventoryHandler from "../netlify/functions/inventory.mts";
import customersPromosHandler from "../netlify/functions/customers-promos.mts";
import settingsHandler from "../netlify/functions/settings.mts";
import reportsHandler from "../netlify/functions/reports.mts";
import notificationsHandler from "../netlify/functions/notifications.mts";

const mockContext = {
  cookies: {
    get: () => undefined,
    set: () => {},
    delete: () => {},
  },
  ip: "127.0.0.1",
} as unknown as Context;

function makeReq(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Request {
  const headers: Record<string, string> = {};
  if (options.token) headers["authorization"] = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";

  return new Request(`http://localhost:8888${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

describe("CaféPOS Backend Integration Tests", () => {
  let localDb: NetlifyDB;
  let adminToken = "";
  let cashierToken = "";
  let kitchenToken = "";

  beforeAll(async () => {
    localDb = new NetlifyDB({ logger: () => {} });
    const url = await localDb.start();
    await localDb.applyMigrations("./netlify/database/migrations");
    process.env.NETLIFY_DB_URL = url;
    process.env.NETLIFY_DB_DRIVER = "server";
    process.env.JWT_SECRET = "test-secret-key-cafepos-integration-2026";
    resetDbCache();
  }, 30000);

  afterAll(async () => {
    await closeDb();
    await localDb.stop();
  }, 15000);

  it("checks /api/health against PostgreSQL", async () => {
    const res = await healthHandler(makeReq("/api/health"), mockContext);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.database).toBe("connected");
  });

  it("authenticates via email/password and PIN, and enforces RBAC", async () => {
    const adminLogin = await authHandler(
      makeReq("/api/auth/login", {
        method: "POST",
        body: { email: "admin@cafesystem.com", password: "password123" },
      }),
      mockContext
    );
    expect(adminLogin.status).toBe(200);
    const adminBody = await adminLogin.json();
    adminToken = adminBody.token;
    expect(adminBody.user.role).toBe("admin");

    const cashierLogin = await authHandler(
      makeReq("/api/auth/login", {
        method: "POST",
        body: { pinCode: "2222" },
      }),
      mockContext
    );
    expect(cashierLogin.status).toBe(200);
    const cashierBody = await cashierLogin.json();
    cashierToken = cashierBody.token;
    expect(cashierBody.user.role).toBe("cashier");

    const kitchenLogin = await authHandler(
      makeReq("/api/auth/login", {
        method: "POST",
        body: { pinCode: "4444" },
      }),
      mockContext
    );
    expect(kitchenLogin.status).toBe(200);
    kitchenToken = (await kitchenLogin.json()).token;

    // Cashier cannot modify store settings
    const forbiddenRes = await settingsHandler(
      makeReq("/api/settings", {
        method: "PUT",
        token: cashierToken,
        body: { tax: { taxRate: 15 } },
      }),
      mockContext
    );
    expect(forbiddenRes.status).toBe(403);
  });

  it("loads seeded products with variants and modifier groups", async () => {
    const res = await productsHandler(
      makeReq("/api/products", { token: cashierToken }),
      mockContext
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.products).toHaveLength(12);
    const latte = body.products.find((p: { name: string }) => p.name === "Latte");
    expect(latte.variants).toHaveLength(3);
    expect(latte.modifierGroups.length).toBeGreaterThanOrEqual(2);
  });

  it("executes full POS flow: Shift -> Open Tab -> Add Item -> KDS -> Table Transfer -> Split Payment -> Receipt -> Refund -> Shift Close", async () => {
    // 1. Open Shift ($100.00 float)
    const openShiftRes = await shiftsHandler(
      makeReq("/api/shifts/open", {
        method: "POST",
        token: cashierToken,
        body: { openingCash: 100, notes: "Morning shift" },
      }),
      mockContext
    );
    expect(openShiftRes.status).toBe(201);
    const shiftId = (await openShiftRes.json()).shift.id;

    // 2. Validate promo COFFEE10
    const promoRes = await customersPromosHandler(
      makeReq("/api/promotions/validate", {
        method: "POST",
        token: cashierToken,
        body: { code: "COFFEE10", subtotal: 10 },
      }),
      mockContext
    );
    expect(promoRes.status).toBe(200);
    expect((await promoRes.json()).discount).toBe(1);

    // 3. Create Dine-in Open Tab (Latte $3.80 + Large +$1.00 + Oat Milk +$0.80 = $5.60 x 2 = $11.20)
    // Promo COFFEE10 = -$1.12 => taxable $10.08 => Tax 10% = $1.01 => Total = $11.09
    const createOrderRes = await ordersHandler(
      makeReq("/api/orders", {
        method: "POST",
        token: cashierToken,
        body: {
          orderType: "dine-in",
          tableNumber: "1",
          customerId: 1,
          promoCode: "COFFEE10",
          payLater: true,
          items: [
            {
              productId: 3, // Latte
              variantId: 8, // Large (+1.00)
              modifierIds: [2], // Oat Milk (+0.80)
              quantity: 2,
              note: "Extra hot",
              splitGroup: 1,
            },
          ],
        },
      }),
      mockContext
    );
    expect(createOrderRes.status).toBe(201);
    const createdOrder = (await createOrderRes.json()).order;
    expect(createdOrder.subtotal).toBe(11.2);
    expect(createdOrder.discount).toBe(1.12);
    expect(createdOrder.tax).toBe(1.01);
    expect(createdOrder.total).toBe(11.09);
    expect(createdOrder.paymentStatus).toBe("unpaid");

    // Verify recipe deducted House Espresso Beans (5000 - 2*18 = 4964)
    const invRes = await inventoryHandler(
      makeReq("/api/inventory", { token: adminToken }),
      mockContext
    );
    const invBody = await invRes.json();
    const beans = invBody.ingredients.find(
      (i: { sku: string }) => i.sku === "INV-BEAN-01"
    );
    expect(beans.currentQty).toBe(4964);

    // 4. Add Croissant ($2.80) to existing open tab
    const addItemRes = await ordersHandler(
      makeReq(`/api/orders/${createdOrder.id}/items`, {
        method: "POST",
        token: cashierToken,
        body: {
          items: [{ productId: 6, quantity: 1, splitGroup: 2 }],
        },
      }),
      mockContext
    );
    expect(addItemRes.status).toBe(200);
    const updatedOrder = (await addItemRes.json()).order;
    expect(updatedOrder.items).toHaveLength(2);
    expect(updatedOrder.subtotal).toBe(14); // 11.20 + 2.80

    // 5. KDS prepares & completes all items -> parent order becomes "ready"
    const kdsRes = await kitchenHandler(
      makeReq("/api/kitchen/queue", { token: kitchenToken }),
      mockContext
    );
    expect(kdsRes.status).toBe(200);
    const kdsBody = await kdsRes.json();
    expect(kdsBody.tickets).toHaveLength(1);

    for (const item of updatedOrder.items) {
      await kitchenHandler(
        makeReq(`/api/kitchen/items/${item.id}`, {
          method: "PATCH",
          token: kitchenToken,
          body: { prepStatus: "preparing" },
        }),
        mockContext
      );
      await kitchenHandler(
        makeReq(`/api/kitchen/items/${item.id}`, {
          method: "PATCH",
          token: kitchenToken,
          body: { prepStatus: "ready" },
        }),
        mockContext
      );
    }

    const afterKds = await ordersHandler(
      makeReq(`/api/orders/${createdOrder.id}`, { token: cashierToken }),
      mockContext
    );
    expect((await afterKds.json()).order.status).toBe("ready");

    // 6. Transfer from Table 1 to Table 2
    const transferRes = await tablesHandler(
      makeReq("/api/tables/transfer", {
        method: "POST",
        token: cashierToken,
        body: { orderId: createdOrder.id, targetTableId: 2 },
      }),
      mockContext
    );
    expect(transferRes.status).toBe(200);

    const tablesRes = await tablesHandler(
      makeReq("/api/tables", { token: cashierToken }),
      mockContext
    );
    const tablesList = (await tablesRes.json()).tables;
    expect(tablesList.find((t: { id: number }) => t.id === 1).status).toBe("available");
    expect(tablesList.find((t: { id: number }) => t.id === 2).status).toBe("occupied");

    // 7. Split Payment: $5.00 Cash (tendered $10.00 -> change $5.00) + remaining Card
    const payRes = await ordersHandler(
      makeReq(`/api/orders/${createdOrder.id}/payments`, {
        method: "POST",
        token: cashierToken,
        body: {
          payments: [
            { method: "cash", amount: 5, tendered: 10, splitGroup: 1 },
            { method: "card", referenceCode: "EDC-9981", splitGroup: 2 },
          ],
        },
      }),
      mockContext
    );
    expect(payRes.status).toBe(200);
    const paidOrder = (await payRes.json()).order;
    expect(paidOrder.paymentStatus).toBe("paid");
    expect(paidOrder.payments).toHaveLength(2);
    expect(paidOrder.payments[0].change).toBe(5);

    // 8. Complete order & generate/print receipt
    const completeRes = await ordersHandler(
      makeReq(`/api/orders/${createdOrder.id}/status`, {
        method: "PATCH",
        token: cashierToken,
        body: { status: "completed" },
      }),
      mockContext
    );
    expect(completeRes.status).toBe(200);
    expect((await completeRes.json()).order.status).toBe("completed");

    const receiptRes = await ordersHandler(
      makeReq(`/api/orders/${createdOrder.id}/receipt/print`, {
        method: "POST",
        token: cashierToken,
      }),
      mockContext
    );
    expect(receiptRes.status).toBe(200);
    expect((await receiptRes.json()).receipt.printCount).toBe(2);

    // 9. Admin issues full refund & restores Croissant stock
    const refundRes = await ordersHandler(
      makeReq(`/api/orders/${createdOrder.id}/refund`, {
        method: "POST",
        token: adminToken,
        body: { reason: "Customer complaint", restoreStock: true },
      }),
      mockContext
    );
    expect(refundRes.status).toBe(200);
    expect((await refundRes.json()).order.paymentStatus).toBe("refunded");

    // 10. Close shift & check Z-Report variance (100 opening + 5 cash sale - 13.86 refund = 91.14)
    const closeShiftRes = await shiftsHandler(
      makeReq(`/api/shifts/${shiftId}/close`, {
        method: "POST",
        token: cashierToken,
        body: { actualCash: 91.14, notes: "Balanced" },
      }),
      mockContext
    );
    expect(closeShiftRes.status).toBe(200);
    const closedShift = (await closeShiftRes.json()).shift;
    expect(closedShift.status).toBe("closed");
  }, 25000);

  it("updates store settings (tax inclusive 12%) and reports dashboard + CSV", async () => {
    const putRes = await settingsHandler(
      makeReq("/api/settings", {
        method: "PUT",
        token: adminToken,
        body: {
          tax: { taxEnabled: true, taxRate: 12, taxInclusive: true },
        },
      }),
      mockContext
    );
    expect(putRes.status).toBe(200);

    // Place a takeaway order under tax-inclusive 12%
    const orderRes = await ordersHandler(
      makeReq("/api/orders", {
        method: "POST",
        token: cashierToken,
        body: {
          orderType: "takeaway",
          customerName: "Budi",
          paymentMethod: "mobile",
          items: [{ productId: 6, quantity: 2 }], // 2 x 2.80 = 5.60 inclusive
        },
      }),
      mockContext
    );
    expect(orderRes.status).toBe(201);
    const order = (await orderRes.json()).order;
    expect(order.total).toBe(5.6);
    expect(order.taxInclusive).toBe(true);
    expect(order.tax).toBe(0.6); // 5.60 - 5.60/1.12 = 0.60

    const dashRes = await reportsHandler(
      makeReq("/api/reports/dashboard", { token: adminToken }),
      mockContext
    );
    expect(dashRes.status).toBe(200);
    const dash = await dashRes.json();
    expect(dash.kpis.todaysOrders).toBeGreaterThanOrEqual(2);

    const csvRes = await reportsHandler(
      makeReq("/api/reports/sales?format=csv", { token: adminToken }),
      mockContext
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    const csvText = await csvRes.text();
    expect(csvText).toContain("Sales by Category");
    expect(csvText).toContain("Croissant");

    const notifRes = await notificationsHandler(
      makeReq("/api/notifications", { token: adminToken }),
      mockContext
    );
    expect(notifRes.status).toBe(200);
    expect((await notifRes.json()).notifications.length).toBeGreaterThan(0);
  });
});
