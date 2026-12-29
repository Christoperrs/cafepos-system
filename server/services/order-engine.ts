import crypto from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema, type DbInstance } from "../../db/index.js";
import { AppError } from "../http.js";
import { fromCents, parseNumericString, toCents } from "../money.js";
import type { AuthUser } from "../auth.js";

type Tx = Parameters<Parameters<DbInstance["transaction"]>[0]>[0];

export interface OrderItemInput {
  productId: number;
  variantId?: number | null;
  modifierIds?: number[];
  quantity: number;
  note?: string | null;
  splitGroup?: number;
}

export interface PaymentInput {
  method: "cash" | "card" | "mobile";
  amount?: number; // in currency units (e.g. dollars); if omitted, pays remaining balance
  tendered?: number; // cash tendered
  referenceCode?: string | null;
  splitGroup?: number | null;
}

export interface CreateOrderInput {
  orderType: "dine-in" | "takeaway" | "delivery";
  tableId?: number | null;
  tableNumber?: string | null;
  customerId?: number | null;
  customerName?: string | null;
  customerPhone?: string | null;
  deliveryAddress?: string | null;
  promoCode?: string | null;
  notes?: string | null;
  payLater?: boolean;
  items: OrderItemInput[];
  payments?: PaymentInput[];
  paymentMethod?: "cash" | "card" | "mobile"; // backward-compatible single payment shortcut
  tendered?: number;
}

export function calculateTotals(params: {
  subtotalCents: number;
  discountCents: number;
  taxEnabled: boolean;
  taxRate: number;
  taxInclusive: boolean;
}) {
  const safeDiscount = Math.min(
    Math.max(0, params.discountCents),
    params.subtotalCents
  );
  const taxableCents = Math.max(0, params.subtotalCents - safeDiscount);

  let taxCents = 0;
  let totalCents = taxableCents;

  if (params.taxEnabled && params.taxRate > 0) {
    if (params.taxInclusive) {
      taxCents = Math.round(
        taxableCents - taxableCents / (1 + params.taxRate / 100)
      );
      totalCents = taxableCents;
    } else {
      taxCents = Math.round(taxableCents * (params.taxRate / 100));
      totalCents = taxableCents + taxCents;
    }
  }

  return {
    subtotalCents: params.subtotalCents,
    discountCents: safeDiscount,
    taxCents,
    totalCents,
  };
}

async function getSettingsRow(tx: Tx) {
  const rows = await tx
    .select()
    .from(schema.storeSettings)
    .where(eq(schema.storeSettings.id, 1))
    .limit(1);
  if (rows[0]) return rows[0];
  const [inserted] = await tx
    .insert(schema.storeSettings)
    .values({ id: 1 })
    .returning();
  return inserted;
}

async function resolveAndDeductItems(params: {
  tx: Tx;
  orderId: number;
  items: OrderItemInput[];
  userId: number;
  notifyLowStock: boolean;
}) {
  const { tx, orderId, items, userId, notifyLowStock } = params;
  let addedSubtotalCents = 0;

  for (const item of items) {
    const [product] = await tx
      .select({
        id: schema.products.id,
        name: schema.products.name,
        priceCents: schema.products.priceCents,
        inStock: schema.products.inStock,
        trackStock: schema.products.trackStock,
        stockQty: schema.products.stockQty,
        lowStockThreshold: schema.products.lowStockThreshold,
        isActive: schema.products.isActive,
        prepStation: schema.categories.prepStation,
      })
      .from(schema.products)
      .innerJoin(
        schema.categories,
        eq(schema.products.categoryId, schema.categories.id)
      )
      .where(eq(schema.products.id, item.productId))
      .limit(1);

    if (!product || !product.isActive) {
      throw new AppError(
        404,
        "PRODUCT_NOT_FOUND",
        `Product #${item.productId} does not exist or is inactive`
      );
    }

    if (!product.inStock) {
      throw new AppError(
        409,
        "OUT_OF_STOCK",
        `Product '${product.name}' is currently out of stock`
      );
    }

    // Resolve variant if specified
    let variantName: string | null = null;
    let variantDeltaCents = 0;
    if (item.variantId) {
      const [variant] = await tx
        .select()
        .from(schema.productVariants)
        .where(
          and(
            eq(schema.productVariants.id, item.variantId),
            eq(schema.productVariants.productId, product.id),
            eq(schema.productVariants.isActive, true)
          )
        )
        .limit(1);
      if (!variant) {
        throw new AppError(
          400,
          "INVALID_VARIANT",
          `Variant #${item.variantId} is not valid for product '${product.name}'`
        );
      }
      variantName = variant.name;
      variantDeltaCents = variant.priceDeltaCents;
    }

    // Resolve modifiers if specified
    const modifierRows: Array<{
      id: number;
      name: string;
      priceDeltaCents: number;
    }> = [];
    if (item.modifierIds && item.modifierIds.length > 0) {
      const uniqueModIds = [...new Set(item.modifierIds)];
      const foundMods = await tx
        .select()
        .from(schema.modifiers)
        .where(
          and(
            inArray(schema.modifiers.id, uniqueModIds),
            eq(schema.modifiers.isAvailable, true)
          )
        );
      if (foundMods.length !== uniqueModIds.length) {
        throw new AppError(
          400,
          "INVALID_MODIFIER",
          "One or more selected modifiers are unavailable or invalid"
        );
      }
      for (const m of foundMods) {
        modifierRows.push({
          id: m.id,
          name: m.name,
          priceDeltaCents: m.priceDeltaCents,
        });
      }
    }

    // Deduct finished product stock if tracked
    if (product.trackStock) {
      if (product.stockQty < item.quantity) {
        throw new AppError(
          409,
          "INSUFFICIENT_STOCK",
          `Insufficient stock for '${product.name}' (available: ${product.stockQty}, requested: ${item.quantity})`
        );
      }
      const nextStock = product.stockQty - item.quantity;
      await tx
        .update(schema.products)
        .set({
          stockQty: nextStock,
          inStock: nextStock > 0,
          updatedAt: new Date(),
        })
        .where(eq(schema.products.id, product.id));

      await tx.insert(schema.stockMovements).values({
        productId: product.id,
        orderId,
        movementType: "sale",
        quantityDelta: String(-item.quantity),
        notes: `Order item sale (${item.quantity}x ${product.name})`,
        createdBy: userId,
      });

      if (notifyLowStock && nextStock <= product.lowStockThreshold) {
        await tx.insert(schema.notifications).values({
          type: "low_stock",
          title: `Low Stock: ${product.name}`,
          message: `${product.name} has only ${nextStock} unit(s) remaining (threshold: ${product.lowStockThreshold}).`,
          targetRole: "admin",
          referenceType: "product",
          referenceId: product.id,
        });
      }
    }

    // Deduct recipe raw ingredients if configured
    const recipes = await tx
      .select()
      .from(schema.productRecipes)
      .where(eq(schema.productRecipes.productId, product.id));

    const matchingRecipes = recipes.filter(
      (r) => r.variantId === null || r.variantId === (item.variantId ?? null)
    );

    for (const r of matchingRecipes) {
      const usedTotal = parseNumericString(r.qtyUsed) * item.quantity;
      if (usedTotal <= 0) continue;

      const [inv] = await tx
        .select()
        .from(schema.inventoryItems)
        .where(eq(schema.inventoryItems.id, r.inventoryItemId))
        .limit(1);

      if (inv) {
        const current = parseNumericString(inv.currentQty);
        const nextQty = Math.max(0, Number((current - usedTotal).toFixed(3)));
        await tx
          .update(schema.inventoryItems)
          .set({
            currentQty: nextQty.toFixed(3),
            updatedAt: new Date(),
          })
          .where(eq(schema.inventoryItems.id, inv.id));

        await tx.insert(schema.stockMovements).values({
          inventoryItemId: inv.id,
          productId: product.id,
          orderId,
          movementType: "sale",
          quantityDelta: (-usedTotal).toFixed(3),
          notes: `Recipe usage for ${item.quantity}x ${product.name}`,
          createdBy: userId,
        });

        const threshold = parseNumericString(inv.minThreshold);
        if (notifyLowStock && nextQty <= threshold) {
          await tx.insert(schema.notifications).values({
            type: "low_stock",
            title: `Low Ingredient: ${inv.name}`,
            message: `${inv.name} is at ${nextQty} ${inv.unit} (minimum: ${threshold} ${inv.unit}).`,
            targetRole: "admin",
            referenceType: "inventory_item",
            referenceId: inv.id,
          });
        }
      }
    }

    const unitPriceCents = product.priceCents + variantDeltaCents;
    const modifiersTotalCents = modifierRows.reduce(
      (sum, m) => sum + m.priceDeltaCents,
      0
    );
    const lineTotalCents =
      (unitPriceCents + modifiersTotalCents) * item.quantity;
    addedSubtotalCents += lineTotalCents;

    const [orderItem] = await tx
      .insert(schema.orderItems)
      .values({
        orderId,
        productId: product.id,
        variantId: item.variantId ?? null,
        productName: product.name,
        variantName,
        prepStation: product.prepStation,
        prepStatus: "pending",
        quantity: item.quantity,
        unitPriceCents,
        modifiersTotalCents,
        lineTotalCents,
        note: item.note?.trim() || null,
        splitGroup: item.splitGroup ?? 1,
      })
      .returning();

    if (modifierRows.length > 0) {
      await tx.insert(schema.orderItemModifiers).values(
        modifierRows.map((m) => ({
          orderItemId: orderItem.id,
          modifierId: m.id,
          modifierName: m.name,
          priceDeltaCents: m.priceDeltaCents,
        }))
      );
    }
  }

  return addedSubtotalCents;
}

async function applyPromotion(params: {
  tx: Tx;
  promoCode: string;
  subtotalCents: number;
  incrementUsage: boolean;
}) {
  const code = params.promoCode.trim().toUpperCase();
  const [promo] = await params.tx
    .select()
    .from(schema.promotions)
    .where(eq(schema.promotions.code, code))
    .limit(1);

  if (!promo || !promo.isActive) {
    throw new AppError(400, "INVALID_PROMO", `Promo code '${code}' is invalid or inactive`);
  }

  const now = new Date();
  if (promo.startsAt && now < promo.startsAt) {
    throw new AppError(400, "PROMO_NOT_STARTED", `Promo code '${code}' is not active yet`);
  }
  if (promo.endsAt && now > promo.endsAt) {
    throw new AppError(400, "PROMO_EXPIRED", `Promo code '${code}' has expired`);
  }
  if (promo.usageLimit !== null && promo.usedCount >= promo.usageLimit) {
    throw new AppError(400, "PROMO_EXHAUSTED", `Promo code '${code}' has reached its usage limit`);
  }
  if (params.subtotalCents < promo.minOrderCents) {
    throw new AppError(
      400,
      "PROMO_MIN_ORDER",
      `Promo code '${code}' requires a minimum subtotal of ${fromCents(promo.minOrderCents)}`
    );
  }

  let discountCents =
    promo.discountType === "percentage"
      ? Math.round((params.subtotalCents * promo.discountValue) / 100)
      : promo.discountValue;

  if (promo.maxDiscountCents !== null) {
    discountCents = Math.min(discountCents, promo.maxDiscountCents);
  }
  discountCents = Math.min(discountCents, params.subtotalCents);

  if (params.incrementUsage) {
    await params.tx
      .update(schema.promotions)
      .set({ usedCount: sql`${schema.promotions.usedCount} + 1` })
      .where(eq(schema.promotions.id, promo.id));
  }

  return {
    promotionId: promo.id,
    promoCode: promo.code,
    discountCents,
  };
}

async function processPaymentsTx(params: {
  tx: Tx;
  order: typeof schema.orders.$inferSelect;
  payments: PaymentInput[];
  shiftId: number | null;
  userId: number;
}) {
  const { tx, order, payments, shiftId, userId } = params;
  let totalAddedPaidCents = 0;

  for (const p of payments) {
    const remainingBefore = Math.max(
      0,
      order.totalCents - (order.paidCents + totalAddedPaidCents)
    );
    if (remainingBefore <= 0) {
      throw new AppError(400, "ALREADY_PAID", "Order is already fully paid");
    }

    const amountCents =
      p.amount !== undefined ? toCents(p.amount) : remainingBefore;
    if (amountCents <= 0) {
      throw new AppError(400, "INVALID_PAYMENT_AMOUNT", "Payment amount must be greater than zero");
    }

    const appliedCents = Math.min(amountCents, remainingBefore);
    let tenderedCents: number | null = null;
    let changeCents = 0;

    if (p.method === "cash") {
      tenderedCents =
        p.tendered !== undefined ? toCents(p.tendered) : amountCents;
      if (tenderedCents < appliedCents) {
        throw new AppError(
          400,
          "INSUFFICIENT_CASH",
          "Cash tendered cannot be less than payment amount"
        );
      }
      changeCents = tenderedCents - appliedCents;
    }

    await tx.insert(schema.payments).values({
      orderId: order.id,
      shiftId,
      method: p.method,
      status: "completed",
      amountCents: appliedCents,
      tenderedCents,
      changeCents,
      referenceCode: p.referenceCode ?? null,
      splitGroup: p.splitGroup ?? null,
      processedBy: userId,
    });

    if (p.method === "cash" && shiftId) {
      await tx.insert(schema.cashDrawerMovements).values({
        shiftId,
        type: "sale_cash",
        amountCents: appliedCents,
        reason: `Cash payment for ${order.orderNumber}`,
        orderId: order.id,
        performedBy: userId,
      });
    }

    totalAddedPaidCents += appliedCents;
  }

  const newPaidCents = order.paidCents + totalAddedPaidCents;
  const newPaymentStatus: "unpaid" | "partial" | "paid" =
    newPaidCents >= order.totalCents
      ? "paid"
      : newPaidCents > 0
      ? "partial"
      : "unpaid";

  const [updatedOrder] = await tx
    .update(schema.orders)
    .set({
      paidCents: newPaidCents,
      paymentStatus: newPaymentStatus,
      updatedAt: new Date(),
    })
    .where(eq(schema.orders.id, order.id))
    .returning();

  // Award customer loyalty points once order becomes fully paid (1 point per $1)
  if (
    order.paymentStatus !== "paid" &&
    newPaymentStatus === "paid" &&
    updatedOrder.customerId
  ) {
    const earnedPoints = Math.floor(updatedOrder.totalCents / 100);
    await tx
      .update(schema.customers)
      .set({
        loyaltyPoints: sql`${schema.customers.loyaltyPoints} + ${earnedPoints}`,
        totalSpentCents: sql`${schema.customers.totalSpentCents} + ${updatedOrder.totalCents}`,
        visitsCount: sql`${schema.customers.visitsCount} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(schema.customers.id, updatedOrder.customerId));

    if (earnedPoints > 0) {
      await tx.insert(schema.loyaltyTransactions).values({
        customerId: updatedOrder.customerId,
        orderId: updatedOrder.id,
        pointsDelta: earnedPoints,
        reason: `Points earned on ${updatedOrder.orderNumber}`,
      });
    }
  }

  return updatedOrder;
}

export async function generateOrGetReceiptTx(tx: Tx, orderId: number, incrementPrint = false) {
  const existing = await tx
    .select()
    .from(schema.receipts)
    .where(eq(schema.receipts.orderId, orderId))
    .limit(1);

  if (existing[0]) {
    if (!incrementPrint) return existing[0];
    const [updated] = await tx
      .update(schema.receipts)
      .set({
        printCount: sql`${schema.receipts.printCount} + 1`,
        lastPrintedAt: new Date(),
      })
      .where(eq(schema.receipts.id, existing[0].id))
      .returning();
    return updated;
  }

  const [order] = await tx
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, orderId))
    .limit(1);
  if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");

  const settings = await getSettingsRow(tx);
  const items = await tx
    .select()
    .from(schema.orderItems)
    .where(eq(schema.orderItems.orderId, orderId));
  const itemIds = items.map((i) => i.id);
  const mods =
    itemIds.length > 0
      ? await tx
          .select()
          .from(schema.orderItemModifiers)
          .where(inArray(schema.orderItemModifiers.orderItemId, itemIds))
      : [];
  const paymentRows = await tx
    .select()
    .from(schema.payments)
    .where(eq(schema.payments.orderId, orderId));

  const receiptNumber = `RCP-${order.orderNumber}`;
  const payload = {
    receiptNumber,
    store: {
      name: settings.cafeName,
      address: settings.address,
      phone: settings.phone,
      email: settings.email,
      currency: settings.currency,
      headerText: settings.receiptHeaderText,
      footerText: settings.receiptFooterText,
      showLogo: settings.receiptShowLogo,
      showTaxDetails: settings.receiptShowTaxDetails,
      showOrderNumber: settings.receiptShowOrderNumber,
    },
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      orderType: order.orderType,
      status: order.status,
      paymentStatus: order.paymentStatus,
      tableNumber: order.tableNumber,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      deliveryAddress: order.deliveryAddress,
      promoCode: order.promoCode,
      createdAt: order.createdAt,
      subtotal: fromCents(order.subtotalCents),
      discount: fromCents(order.discountCents),
      taxLabel: settings.taxLabel,
      taxRate: parseNumericString(order.taxRate),
      taxInclusive: order.taxInclusive,
      tax: fromCents(order.taxCents),
      total: fromCents(order.totalCents),
      paid: fromCents(order.paidCents),
    },
    items: items.map((i) => ({
      name: i.productName,
      variant: i.variantName,
      quantity: i.quantity,
      unitPrice: fromCents(i.unitPriceCents),
      modifiers: mods
        .filter((m) => m.orderItemId === i.id)
        .map((m) => ({
          name: m.modifierName,
          priceDelta: fromCents(m.priceDeltaCents),
        })),
      lineTotal: fromCents(i.lineTotalCents),
      note: i.note,
    })),
    payments: paymentRows.map((p) => ({
      method: p.method,
      amount: fromCents(p.amountCents),
      tendered: p.tenderedCents !== null ? fromCents(p.tenderedCents) : null,
      change: fromCents(p.changeCents),
      referenceCode: p.referenceCode,
      paidAt: p.paidAt,
    })),
  };

  const [created] = await tx
    .insert(schema.receipts)
    .values({
      orderId: order.id,
      receiptNumber,
      payload,
      printCount: 1,
    })
    .returning();

  return created;
}

export async function getOrderDetails(orderId: number) {
  const db = getDb();
  const [order] = await db
    .select()
    .from(schema.orders)
    .where(eq(schema.orders.id, orderId))
    .limit(1);

  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order #${orderId} not found`);
  }

  const items = await db
    .select()
    .from(schema.orderItems)
    .where(eq(schema.orderItems.orderId, orderId));

  const itemIds = items.map((i) => i.id);
  const itemModifiers =
    itemIds.length > 0
      ? await db
          .select()
          .from(schema.orderItemModifiers)
          .where(inArray(schema.orderItemModifiers.orderItemId, itemIds))
      : [];

  const orderPayments = await db
    .select()
    .from(schema.payments)
    .where(eq(schema.payments.orderId, orderId));

  const orderRefunds = await db
    .select()
    .from(schema.refunds)
    .where(eq(schema.refunds.orderId, orderId));

  return serializeOrder(order, items, itemModifiers, orderPayments, orderRefunds);
}

export function serializeOrder(
  order: typeof schema.orders.$inferSelect,
  items: Array<typeof schema.orderItems.$inferSelect>,
  itemModifiers: Array<typeof schema.orderItemModifiers.$inferSelect>,
  orderPayments: Array<typeof schema.payments.$inferSelect>,
  orderRefunds: Array<typeof schema.refunds.$inferSelect> = []
) {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    orderType: order.orderType,
    status: order.status,
    paymentStatus: order.paymentStatus,
    tableId: order.tableId,
    tableNumber: order.tableNumber,
    customerId: order.customerId,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    deliveryAddress: order.deliveryAddress,
    shiftId: order.shiftId,
    promoCode: order.promoCode,
    cashierId: order.cashierId,
    waiterId: order.waiterId,
    subtotal: fromCents(order.subtotalCents),
    discount: fromCents(order.discountCents),
    taxRate: parseNumericString(order.taxRate),
    taxInclusive: order.taxInclusive,
    tax: fromCents(order.taxCents),
    total: fromCents(order.totalCents),
    paid: fromCents(order.paidCents),
    balanceDue: fromCents(Math.max(0, order.totalCents - order.paidCents)),
    notes: order.notes,
    cancelReason: order.cancelReason,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    completedAt: order.completedAt,
    cancelledAt: order.cancelledAt,
    items: items.map((i) => ({
      id: i.id,
      productId: i.productId,
      variantId: i.variantId,
      productName: i.productName,
      variantName: i.variantName,
      prepStation: i.prepStation,
      prepStatus: i.prepStatus,
      quantity: i.quantity,
      unitPrice: fromCents(i.unitPriceCents),
      modifiersTotal: fromCents(i.modifiersTotalCents),
      lineTotal: fromCents(i.lineTotalCents),
      note: i.note,
      splitGroup: i.splitGroup,
      modifiers: itemModifiers
        .filter((m) => m.orderItemId === i.id)
        .map((m) => ({
          id: m.id,
          modifierId: m.modifierId,
          name: m.modifierName,
          priceDelta: fromCents(m.priceDeltaCents),
        })),
    })),
    payments: orderPayments.map((p) => ({
      id: p.id,
      method: p.method,
      status: p.status,
      amount: fromCents(p.amountCents),
      tendered: p.tenderedCents !== null ? fromCents(p.tenderedCents) : null,
      change: fromCents(p.changeCents),
      referenceCode: p.referenceCode,
      splitGroup: p.splitGroup,
      paidAt: p.paidAt,
    })),
    refunds: orderRefunds.map((r) => ({
      id: r.id,
      amount: fromCents(r.amountCents),
      reason: r.reason,
      restoreStock: r.restoreStock,
      approvedBy: r.approvedBy,
      createdAt: r.createdAt,
    })),
  };
}

export async function createOrder(input: CreateOrderInput, user: AuthUser) {
  const db = getDb();

  if (input.orderType === "dine-in" && !input.tableId && !input.tableNumber) {
    throw new AppError(
      400,
      "TABLE_REQUIRED",
      "Table ID or table number is required for dine-in orders"
    );
  }
  if (input.orderType === "delivery" && !input.deliveryAddress?.trim()) {
    throw new AppError(
      400,
      "DELIVERY_ADDRESS_REQUIRED",
      "Delivery address is required for delivery orders"
    );
  }

  const orderId = await db.transaction(async (tx) => {
    const settings = await getSettingsRow(tx);

    // Find open shift if available
    const [openShift] = await tx
      .select()
      .from(schema.shifts)
      .where(eq(schema.shifts.status, "open"))
      .orderBy(desc(schema.shifts.openedAt))
      .limit(1);

    // Resolve floor table if dine-in
    let resolvedTableId: number | null = null;
    let resolvedTableNumber: string | null = input.tableNumber?.trim() || null;

    if (input.orderType === "dine-in") {
      const tableQuery = input.tableId
        ? await tx
            .select()
            .from(schema.cafeTables)
            .where(eq(schema.cafeTables.id, input.tableId))
            .limit(1)
        : resolvedTableNumber
        ? await tx
            .select()
            .from(schema.cafeTables)
            .where(eq(schema.cafeTables.tableNumber, resolvedTableNumber))
            .limit(1)
        : [];

      const table = tableQuery[0];
      if (table) {
        if (table.status === "occupied" && table.currentOrderId) {
          throw new AppError(
            409,
            "TABLE_OCCUPIED",
            `Table ${table.tableNumber} already has an active order (#${table.currentOrderId}). Add items to that order instead.`
          );
        }
        resolvedTableId = table.id;
        resolvedTableNumber = table.tableNumber;
      }
    }

    // Resolve or lookup customer if customerId or phone provided
    let resolvedCustomerId: number | null = input.customerId ?? null;
    let resolvedCustomerName: string | null = input.customerName?.trim() || null;
    let resolvedCustomerPhone: string | null = input.customerPhone?.trim() || null;
    let resolvedDeliveryAddress: string | null =
      input.deliveryAddress?.trim() || null;

    if (resolvedCustomerId) {
      const [cust] = await tx
        .select()
        .from(schema.customers)
        .where(eq(schema.customers.id, resolvedCustomerId))
        .limit(1);
      if (!cust) {
        throw new AppError(404, "CUSTOMER_NOT_FOUND", "Customer not found");
      }
      resolvedCustomerName = resolvedCustomerName ?? cust.name;
      resolvedCustomerPhone = resolvedCustomerPhone ?? cust.phone;
      resolvedDeliveryAddress = resolvedDeliveryAddress ?? cust.defaultAddress;
    } else if (resolvedCustomerPhone) {
      const [custByPhone] = await tx
        .select()
        .from(schema.customers)
        .where(eq(schema.customers.phone, resolvedCustomerPhone))
        .limit(1);
      if (custByPhone) {
        resolvedCustomerId = custByPhone.id;
        resolvedCustomerName = resolvedCustomerName ?? custByPhone.name;
      }
    }

    // Insert placeholder order first so stock movements & items reference orderId
    const [inserted] = await tx
      .insert(schema.orders)
      .values({
        orderNumber: `TMP-${crypto.randomUUID()}`,
        orderType: input.orderType,
        status: "pending",
        paymentStatus: "unpaid",
        tableId: resolvedTableId,
        tableNumber: resolvedTableNumber,
        customerId: resolvedCustomerId,
        customerName: resolvedCustomerName,
        customerPhone: resolvedCustomerPhone,
        deliveryAddress: resolvedDeliveryAddress,
        shiftId: openShift?.id ?? null,
        cashierId: user.role === "waiter" ? null : user.id,
        waiterId: user.role === "waiter" ? user.id : null,
        taxRate: settings.taxRate,
        taxInclusive: settings.taxInclusive,
        notes: input.notes?.trim() || null,
      })
      .returning();

    const orderNumber = `ORD${1000 + inserted.id}`;

    // Resolve items, variants, modifiers & deduct stock
    const subtotalCents = await resolveAndDeductItems({
      tx,
      orderId: inserted.id,
      items: input.items,
      userId: user.id,
      notifyLowStock: settings.notifyLowStock,
    });

    // Apply promo if provided
    let promotionId: number | null = null;
    let promoCode: string | null = null;
    let discountCents = 0;

    if (input.promoCode?.trim()) {
      const promoResult = await applyPromotion({
        tx,
        promoCode: input.promoCode,
        subtotalCents,
        incrementUsage: true,
      });
      promotionId = promoResult.promotionId;
      promoCode = promoResult.promoCode;
      discountCents = promoResult.discountCents;
    }

    const totals = calculateTotals({
      subtotalCents,
      discountCents,
      taxEnabled: settings.taxEnabled,
      taxRate: parseNumericString(settings.taxRate),
      taxInclusive: settings.taxInclusive,
    });

    const [updatedOrder] = await tx
      .update(schema.orders)
      .set({
        orderNumber,
        promotionId,
        promoCode,
        subtotalCents: totals.subtotalCents,
        discountCents: totals.discountCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
      })
      .where(eq(schema.orders.id, inserted.id))
      .returning();

    // Mark dine-in table occupied
    if (resolvedTableId) {
      await tx
        .update(schema.cafeTables)
        .set({
          status: "occupied",
          currentOrderId: updatedOrder.id,
          updatedAt: new Date(),
        })
        .where(eq(schema.cafeTables.id, resolvedTableId));
    }

    // Process payments unless payLater is true
    const paymentsToProcess: PaymentInput[] = input.payLater
      ? []
      : input.payments && input.payments.length > 0
      ? input.payments
      : input.paymentMethod
      ? [{ method: input.paymentMethod, tendered: input.tendered }]
      : [];

    if (paymentsToProcess.length > 0) {
      await processPaymentsTx({
        tx,
        order: updatedOrder,
        payments: paymentsToProcess,
        shiftId: openShift?.id ?? null,
        userId: user.id,
      });
      await generateOrGetReceiptTx(tx, updatedOrder.id, false);
    }

    if (settings.notifyOrders) {
      await tx.insert(schema.notifications).values({
        type: "new_order",
        title: `New Order ${orderNumber}`,
        message: `${input.orderType} order ${orderNumber} (${fromCents(totals.totalCents)} ${settings.currency}) placed by ${user.name}.`,
        targetRole: "kitchen",
        referenceType: "order",
        referenceId: updatedOrder.id,
      });
    }

    return updatedOrder.id;
  });

  return getOrderDetails(orderId);
}

export async function addItemsToOrder(
  orderId: number,
  items: OrderItemInput[],
  user: AuthUser
) {
  const db = getDb();

  await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, orderId))
      .limit(1);

    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    if (order.status === "completed" || order.status === "cancelled") {
      throw new AppError(
        409,
        "ORDER_CLOSED",
        `Cannot add items to a ${order.status} order`
      );
    }

    const settings = await getSettingsRow(tx);
    const addedSubtotalCents = await resolveAndDeductItems({
      tx,
      orderId: order.id,
      items,
      userId: user.id,
      notifyLowStock: settings.notifyLowStock,
    });

    const newSubtotalCents = order.subtotalCents + addedSubtotalCents;
    let discountCents = order.discountCents;
    if (order.promoCode) {
      const promoResult = await applyPromotion({
        tx,
        promoCode: order.promoCode,
        subtotalCents: newSubtotalCents,
        incrementUsage: false,
      });
      discountCents = promoResult.discountCents;
    }

    const totals = calculateTotals({
      subtotalCents: newSubtotalCents,
      discountCents,
      taxEnabled: settings.taxEnabled,
      taxRate: parseNumericString(order.taxRate),
      taxInclusive: order.taxInclusive,
    });

    const newPaymentStatus: "unpaid" | "partial" | "paid" =
      order.paidCents >= totals.totalCents
        ? "paid"
        : order.paidCents > 0
        ? "partial"
        : "unpaid";

    await tx
      .update(schema.orders)
      .set({
        subtotalCents: totals.subtotalCents,
        discountCents: totals.discountCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
        paymentStatus: newPaymentStatus,
        updatedAt: new Date(),
      })
      .where(eq(schema.orders.id, order.id));
  });

  return getOrderDetails(orderId);
}

export async function addPaymentsToOrder(
  orderId: number,
  payments: PaymentInput[],
  user: AuthUser
) {
  const db = getDb();

  await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, orderId))
      .limit(1);

    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    if (order.status === "cancelled") {
      throw new AppError(409, "ORDER_CANCELLED", "Cannot pay a cancelled order");
    }

    const [openShift] = await tx
      .select()
      .from(schema.shifts)
      .where(eq(schema.shifts.status, "open"))
      .orderBy(desc(schema.shifts.openedAt))
      .limit(1);

    const updated = await processPaymentsTx({
      tx,
      order,
      payments,
      shiftId: order.shiftId ?? openShift?.id ?? null,
      userId: user.id,
    });

    if (updated.paymentStatus === "paid") {
      await generateOrGetReceiptTx(tx, updated.id, false);
    }
  });

  return getOrderDetails(orderId);
}

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  pending: ["preparing", "ready", "served", "completed", "cancelled"],
  preparing: ["ready", "served", "completed", "cancelled"],
  ready: ["served", "completed", "cancelled"],
  served: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

export async function updateOrderStatus(
  orderId: number,
  nextStatus: "pending" | "preparing" | "ready" | "served" | "completed" | "cancelled",
  user: AuthUser,
  reason?: string
) {
  if (nextStatus === "cancelled") {
    return cancelOrder(orderId, user, reason ?? "Cancelled by staff");
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, orderId))
      .limit(1);

    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    if (order.status === nextStatus) return;

    const allowed = ALLOWED_TRANSITIONS[order.status] ?? [];
    if (!allowed.includes(nextStatus)) {
      throw new AppError(
        409,
        "INVALID_STATUS_TRANSITION",
        `Cannot transition order from '${order.status}' to '${nextStatus}'`
      );
    }

    if (nextStatus === "completed" && order.paymentStatus !== "paid") {
      throw new AppError(
        409,
        "UNPAID_ORDER",
        "Order must be fully paid before marking as completed"
      );
    }

    const now = new Date();
    await tx
      .update(schema.orders)
      .set({
        status: nextStatus,
        completedAt: nextStatus === "completed" ? now : order.completedAt,
        updatedAt: now,
      })
      .where(eq(schema.orders.id, order.id));

    if (nextStatus === "completed" && order.tableId) {
      await tx
        .update(schema.cafeTables)
        .set({
          status: "cleaning",
          currentOrderId: null,
          updatedAt: now,
        })
        .where(eq(schema.cafeTables.id, order.tableId));
    }

    if (nextStatus === "ready") {
      await tx.insert(schema.notifications).values({
        type: "order_ready",
        title: `Order ${order.orderNumber} Ready`,
        message: `Order ${order.orderNumber} is ready to be served/picked up.`,
        targetRole: "waiter",
        referenceType: "order",
        referenceId: order.id,
      });
    }
  });

  return getOrderDetails(orderId);
}

async function restoreOrderStockTx(tx: Tx, orderId: number, userId: number, reasonPrefix: string) {
  const items = await tx
    .select()
    .from(schema.orderItems)
    .where(eq(schema.orderItems.orderId, orderId));

  for (const item of items) {
    if (!item.productId) continue;
    const [product] = await tx
      .select()
      .from(schema.products)
      .where(eq(schema.products.id, item.productId))
      .limit(1);

    if (product && product.trackStock) {
      const nextStock = product.stockQty + item.quantity;
      await tx
        .update(schema.products)
        .set({
          stockQty: nextStock,
          inStock: true,
          updatedAt: new Date(),
        })
        .where(eq(schema.products.id, product.id));

      await tx.insert(schema.stockMovements).values({
        productId: product.id,
        orderId,
        movementType: "refund_restore",
        quantityDelta: String(item.quantity),
        notes: `${reasonPrefix}: restored ${item.quantity}x ${product.name}`,
        createdBy: userId,
      });
    }
  }
}

export async function cancelOrder(orderId: number, user: AuthUser, reason: string) {
  const db = getDb();
  await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, orderId))
      .limit(1);

    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    if (order.status === "completed") {
      throw new AppError(
        409,
        "CANNOT_CANCEL_COMPLETED",
        "Completed orders cannot be cancelled; issue a refund instead"
      );
    }
    if (order.status === "cancelled") {
      throw new AppError(409, "ALREADY_CANCELLED", "Order is already cancelled");
    }

    const now = new Date();
    await tx
      .update(schema.orders)
      .set({
        status: "cancelled",
        cancelReason: reason,
        cancelledBy: user.id,
        cancelledAt: now,
        updatedAt: now,
      })
      .where(eq(schema.orders.id, order.id));

    await tx
      .update(schema.orderItems)
      .set({ prepStatus: "cancelled" })
      .where(eq(schema.orderItems.orderId, order.id));

    if (order.tableId) {
      await tx
        .update(schema.cafeTables)
        .set({
          status: "available",
          currentOrderId: null,
          updatedAt: now,
        })
        .where(eq(schema.cafeTables.id, order.tableId));
    }

    await restoreOrderStockTx(tx, order.id, user.id, "Order cancelled");
  });

  return getOrderDetails(orderId);
}

export async function refundOrder(params: {
  orderId: number;
  amount?: number;
  paymentId?: number;
  reason: string;
  restoreStock: boolean;
  user: AuthUser;
}) {
  const db = getDb();
  await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(schema.orders)
      .where(eq(schema.orders.id, params.orderId))
      .limit(1);

    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    if (order.paidCents <= 0) {
      throw new AppError(409, "NOTHING_TO_REFUND", "Order has no paid balance to refund");
    }

    const existingRefunds = await tx
      .select()
      .from(schema.refunds)
      .where(eq(schema.refunds.orderId, order.id));
    const alreadyRefundedCents = existingRefunds.reduce(
      (sum, r) => sum + r.amountCents,
      0
    );
    const refundableCents = order.paidCents - alreadyRefundedCents;
    if (refundableCents <= 0) {
      throw new AppError(409, "FULLY_REFUNDED", "Order has already been fully refunded");
    }

    const refundAmountCents =
      params.amount !== undefined ? toCents(params.amount) : refundableCents;
    if (refundAmountCents <= 0 || refundAmountCents > refundableCents) {
      throw new AppError(
        400,
        "INVALID_REFUND_AMOUNT",
        `Refund amount must be between 0.01 and ${fromCents(refundableCents)}`
      );
    }

    await tx.insert(schema.refunds).values({
      orderId: order.id,
      paymentId: params.paymentId ?? null,
      amountCents: refundAmountCents,
      reason: params.reason,
      restoreStock: params.restoreStock,
      approvedBy: params.user.id,
    });

    const totalRefundedAfter = alreadyRefundedCents + refundAmountCents;
    const isFullRefund = totalRefundedAfter >= order.paidCents;

    if (isFullRefund) {
      await tx
        .update(schema.orders)
        .set({
          paymentStatus: "refunded",
          updatedAt: new Date(),
        })
        .where(eq(schema.orders.id, order.id));

      await tx
        .update(schema.payments)
        .set({ status: "refunded" })
        .where(eq(schema.payments.orderId, order.id));

      if (params.restoreStock) {
        await restoreOrderStockTx(tx, order.id, params.user.id, "Order refunded");
      }
    }

    const [openShift] = await tx
      .select()
      .from(schema.shifts)
      .where(eq(schema.shifts.status, "open"))
      .orderBy(desc(schema.shifts.openedAt))
      .limit(1);

    if (openShift) {
      await tx.insert(schema.cashDrawerMovements).values({
        shiftId: openShift.id,
        type: "refund_cash",
        amountCents: refundAmountCents,
        reason: `Refund for ${order.orderNumber}: ${params.reason}`,
        orderId: order.id,
        performedBy: params.user.id,
      });
    }
  });

  return getOrderDetails(params.orderId);
}
