import {
  pgTable,
  pgEnum,
  serial,
  integer,
  text,
  boolean,
  numeric,
  timestamp,
  jsonb,
  uuid,
  primaryKey,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// ============================================================================
// ENUMS
// ============================================================================

export const userRoleEnum = pgEnum("user_role", [
  "admin",
  "cashier",
  "waiter",
  "kitchen",
]);

export const prepStationEnum = pgEnum("prep_station", [
  "bar",
  "kitchen",
  "pastry",
]);

export const modifierSelectionTypeEnum = pgEnum("modifier_selection_type", [
  "single",
  "multiple",
]);

export const tableStatusEnum = pgEnum("table_status", [
  "available",
  "occupied",
  "reserved",
  "cleaning",
]);

export const orderTypeEnum = pgEnum("order_type", [
  "dine-in",
  "takeaway",
  "delivery",
]);

export const orderStatusEnum = pgEnum("order_status", [
  "pending",
  "preparing",
  "ready",
  "served",
  "completed",
  "cancelled",
]);

export const paymentStatusEnum = pgEnum("payment_status", [
  "unpaid",
  "partial",
  "paid",
  "refunded",
]);

export const itemPrepStatusEnum = pgEnum("item_prep_status", [
  "pending",
  "preparing",
  "ready",
  "served",
  "cancelled",
]);

export const paymentMethodEnum = pgEnum("payment_method", [
  "cash",
  "card",
  "mobile",
]);

export const transactionStatusEnum = pgEnum("transaction_status", [
  "pending",
  "completed",
  "failed",
  "refunded",
]);

export const discountTypeEnum = pgEnum("discount_type", [
  "percentage",
  "fixed_amount",
]);

export const shiftStatusEnum = pgEnum("shift_status", ["open", "closed"]);

export const cashMovementTypeEnum = pgEnum("cash_movement_type", [
  "cash_in",
  "cash_out",
  "sale_cash",
  "refund_cash",
]);

export const stockMovementTypeEnum = pgEnum("stock_movement_type", [
  "sale",
  "restock",
  "waste",
  "adjustment",
  "refund_restore",
]);

export const notificationTypeEnum = pgEnum("notification_type", [
  "new_order",
  "low_stock",
  "order_ready",
  "shift_alert",
  "daily_report",
  "system",
]);

// ============================================================================
// 1. USERS & SESSIONS (Auth & RBAC)
// ============================================================================

export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    pinCodeHash: text("pin_code_hash"),
    role: userRoleEnum("role").notNull().default("cashier"),
    avatar: text("avatar"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [uniqueIndex("users_email_idx").on(t.email)]
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_idx").on(t.tokenHash),
    index("sessions_user_id_idx").on(t.userId),
  ]
);

// ============================================================================
// 2. STORE SETTINGS (Singleton Configuration)
// ============================================================================

export const storeSettings = pgTable("store_settings", {
  id: integer("id").primaryKey().default(1),
  // General
  cafeName: text("cafe_name").notNull().default("CaféPOS"),
  address: text("address").notNull().default("123 Coffee Street"),
  phone: text("phone").notNull().default("+1 (555) 123-4567"),
  email: text("email").notNull().default("contact@cafepos.com"),
  currency: text("currency").notNull().default("USD"),
  timezone: text("timezone").notNull().default("America/New_York"),
  // Tax
  taxEnabled: boolean("tax_enabled").notNull().default(true),
  taxRate: numeric("tax_rate", { precision: 5, scale: 2 })
    .notNull()
    .default("10.00"),
  taxLabel: text("tax_label").notNull().default("Sales Tax"),
  taxInclusive: boolean("tax_inclusive").notNull().default(false),
  // Receipt
  receiptHeaderText: text("receipt_header_text")
    .notNull()
    .default("Thank you for your purchase!"),
  receiptFooterText: text("receipt_footer_text")
    .notNull()
    .default("Visit us again soon!"),
  receiptShowLogo: boolean("receipt_show_logo").notNull().default(true),
  receiptShowTaxDetails: boolean("receipt_show_tax_details")
    .notNull()
    .default(true),
  receiptShowOrderNumber: boolean("receipt_show_order_number")
    .notNull()
    .default(true),
  receiptPrintAutomatically: boolean("receipt_print_automatically")
    .notNull()
    .default(false),
  // Notifications
  notifyOrders: boolean("notify_orders").notNull().default(true),
  notifyLowStock: boolean("notify_low_stock").notNull().default(true),
  notifyDailyReports: boolean("notify_daily_reports").notNull().default(true),
  notifyEmail: boolean("notify_email").notNull().default(true),
  notifySound: boolean("notify_sound").notNull().default(true),
  updatedBy: integer("updated_by").references(() => users.id, {
    onDelete: "set null",
  }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ============================================================================
// 3. CATALOG: CATEGORIES, PRODUCTS, VARIANTS & MODIFIERS
// ============================================================================

export const categories = pgTable(
  "categories",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    icon: text("icon").notNull().default("coffee"),
    color: text("color").notNull().default("#e57373"),
    prepStation: prepStationEnum("prep_station").notNull().default("bar"),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [uniqueIndex("categories_name_idx").on(t.name)]
);

export const products = pgTable(
  "products",
  {
    id: serial("id").primaryKey(),
    categoryId: integer("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "restrict" }),
    sku: text("sku"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    priceCents: integer("price_cents").notNull(),
    costPriceCents: integer("cost_price_cents").notNull().default(0),
    imageUrl: text("image_url"),
    inStock: boolean("in_stock").notNull().default(true),
    trackStock: boolean("track_stock").notNull().default(false),
    stockQty: integer("stock_qty").notNull().default(0),
    lowStockThreshold: integer("low_stock_threshold").notNull().default(10),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("products_sku_idx").on(t.sku),
    index("products_category_idx").on(t.categoryId),
  ]
);

export const productVariants = pgTable(
  "product_variants",
  {
    id: serial("id").primaryKey(),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priceDeltaCents: integer("price_delta_cents").notNull().default(0),
    skuSuffix: text("sku_suffix"),
    isDefault: boolean("is_default").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
  },
  (t) => [index("product_variants_product_idx").on(t.productId)]
);

export const modifierGroups = pgTable("modifier_groups", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  selectionType: modifierSelectionTypeEnum("selection_type")
    .notNull()
    .default("single"),
  isRequired: boolean("is_required").notNull().default(false),
  minSelect: integer("min_select").notNull().default(0),
  maxSelect: integer("max_select").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const modifiers = pgTable(
  "modifiers",
  {
    id: serial("id").primaryKey(),
    groupId: integer("group_id")
      .notNull()
      .references(() => modifierGroups.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priceDeltaCents: integer("price_delta_cents").notNull().default(0),
    isAvailable: boolean("is_available").notNull().default(true),
  },
  (t) => [index("modifiers_group_idx").on(t.groupId)]
);

export const productModifierGroups = pgTable(
  "product_modifier_groups",
  {
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    modifierGroupId: integer("modifier_group_id")
      .notNull()
      .references(() => modifierGroups.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.productId, t.modifierGroupId] })]
);

// ============================================================================
// 4. INVENTORY, RECIPES & STOCK MOVEMENTS
// ============================================================================

export const inventoryItems = pgTable(
  "inventory_items",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    sku: text("sku"),
    unit: text("unit").notNull().default("pcs"),
    currentQty: numeric("current_qty", { precision: 12, scale: 3 })
      .notNull()
      .default("0.000"),
    minThreshold: numeric("min_threshold", { precision: 12, scale: 3 })
      .notNull()
      .default("10.000"),
    costPerUnitCents: integer("cost_per_unit_cents").notNull().default(0),
    supplierName: text("supplier_name"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [uniqueIndex("inventory_items_sku_idx").on(t.sku)]
);

export const productRecipes = pgTable(
  "product_recipes",
  {
    id: serial("id").primaryKey(),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    variantId: integer("variant_id").references(() => productVariants.id, {
      onDelete: "cascade",
    }),
    inventoryItemId: integer("inventory_item_id")
      .notNull()
      .references(() => inventoryItems.id, { onDelete: "cascade" }),
    qtyUsed: numeric("qty_used", { precision: 12, scale: 3 }).notNull(),
  },
  (t) => [
    index("product_recipes_product_idx").on(t.productId),
    index("product_recipes_item_idx").on(t.inventoryItemId),
  ]
);

// ============================================================================
// 5. FLOOR TABLES, CUSTOMERS & PROMOTIONS
// ============================================================================

export const cafeTables = pgTable(
  "cafe_tables",
  {
    id: serial("id").primaryKey(),
    tableNumber: text("table_number").notNull(),
    zone: text("zone").notNull().default("Main Floor"),
    capacity: integer("capacity").notNull().default(4),
    status: tableStatusEnum("status").notNull().default("available"),
    currentOrderId: integer("current_order_id"),
    isActive: boolean("is_active").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [uniqueIndex("cafe_tables_number_idx").on(t.tableNumber)]
);

export const customers = pgTable(
  "customers",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    phone: text("phone"),
    email: text("email"),
    defaultAddress: text("default_address"),
    loyaltyPoints: integer("loyalty_points").notNull().default(0),
    totalSpentCents: integer("total_spent_cents").notNull().default(0),
    visitsCount: integer("visits_count").notNull().default(0),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("customers_phone_idx").on(t.phone),
    uniqueIndex("customers_email_idx").on(t.email),
  ]
);

export const promotions = pgTable(
  "promotions",
  {
    id: serial("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    discountType: discountTypeEnum("discount_type").notNull(),
    discountValue: integer("discount_value").notNull(),
    minOrderCents: integer("min_order_cents").notNull().default(0),
    maxDiscountCents: integer("max_discount_cents"),
    usageLimit: integer("usage_limit"),
    usedCount: integer("used_count").notNull().default(0),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [uniqueIndex("promotions_code_idx").on(t.code)]
);

// ============================================================================
// 6. SHIFTS & CASH DRAWER
// ============================================================================

export const shifts = pgTable(
  "shifts",
  {
    id: serial("id").primaryKey(),
    openedBy: integer("opened_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    closedBy: integer("closed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    status: shiftStatusEnum("status").notNull().default("open"),
    openingCashCents: integer("opening_cash_cents").notNull().default(0),
    expectedCashCents: integer("expected_cash_cents"),
    actualCashCents: integer("actual_cash_cents"),
    varianceCents: integer("variance_cents"),
    notes: text("notes"),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [index("shifts_status_idx").on(t.status)]
);

// ============================================================================
// 7. ORDERS, ORDER ITEMS & ITEM MODIFIERS
// ============================================================================

export const orders = pgTable(
  "orders",
  {
    id: serial("id").primaryKey(),
    orderNumber: text("order_number").notNull(),
    orderType: orderTypeEnum("order_type").notNull(),
    status: orderStatusEnum("status").notNull().default("pending"),
    paymentStatus: paymentStatusEnum("payment_status")
      .notNull()
      .default("unpaid"),
    tableId: integer("table_id").references(() => cafeTables.id, {
      onDelete: "set null",
    }),
    tableNumber: text("table_number"),
    customerId: integer("customer_id").references(() => customers.id, {
      onDelete: "set null",
    }),
    customerName: text("customer_name"),
    customerPhone: text("customer_phone"),
    deliveryAddress: text("delivery_address"),
    shiftId: integer("shift_id").references(() => shifts.id, {
      onDelete: "set null",
    }),
    promotionId: integer("promotion_id").references(() => promotions.id, {
      onDelete: "set null",
    }),
    promoCode: text("promo_code"),
    cashierId: integer("cashier_id").references(() => users.id, {
      onDelete: "set null",
    }),
    waiterId: integer("waiter_id").references(() => users.id, {
      onDelete: "set null",
    }),
    subtotalCents: integer("subtotal_cents").notNull().default(0),
    discountCents: integer("discount_cents").notNull().default(0),
    taxRate: numeric("tax_rate", { precision: 5, scale: 2 })
      .notNull()
      .default("10.00"),
    taxInclusive: boolean("tax_inclusive").notNull().default(false),
    taxCents: integer("tax_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull().default(0),
    paidCents: integer("paid_cents").notNull().default(0),
    notes: text("notes"),
    cancelReason: text("cancel_reason"),
    cancelledBy: integer("cancelled_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("orders_number_idx").on(t.orderNumber),
    index("orders_status_idx").on(t.status),
    index("orders_created_at_idx").on(t.createdAt),
    index("orders_table_idx").on(t.tableId),
    index("orders_customer_idx").on(t.customerId),
    index("orders_shift_idx").on(t.shiftId),
  ]
);

export const orderItems = pgTable(
  "order_items",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    productId: integer("product_id").references(() => products.id, {
      onDelete: "set null",
    }),
    variantId: integer("variant_id").references(() => productVariants.id, {
      onDelete: "set null",
    }),
    productName: text("product_name").notNull(),
    variantName: text("variant_name"),
    prepStation: prepStationEnum("prep_station").notNull().default("bar"),
    prepStatus: itemPrepStatusEnum("prep_status").notNull().default("pending"),
    quantity: integer("quantity").notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    modifiersTotalCents: integer("modifiers_total_cents").notNull().default(0),
    lineTotalCents: integer("line_total_cents").notNull(),
    note: text("note"),
    splitGroup: integer("split_group").notNull().default(1),
    preparedAt: timestamp("prepared_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("order_items_order_idx").on(t.orderId),
    index("order_items_prep_status_idx").on(t.prepStatus),
  ]
);

export const orderItemModifiers = pgTable(
  "order_item_modifiers",
  {
    id: serial("id").primaryKey(),
    orderItemId: integer("order_item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "cascade" }),
    modifierId: integer("modifier_id").references(() => modifiers.id, {
      onDelete: "set null",
    }),
    modifierName: text("modifier_name").notNull(),
    priceDeltaCents: integer("price_delta_cents").notNull().default(0),
  },
  (t) => [index("order_item_modifiers_item_idx").on(t.orderItemId)]
);

// ============================================================================
// 8. PAYMENTS, REFUNDS, RECEIPTS & LEDGERS
// ============================================================================

export const payments = pgTable(
  "payments",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    shiftId: integer("shift_id").references(() => shifts.id, {
      onDelete: "set null",
    }),
    method: paymentMethodEnum("method").notNull(),
    status: transactionStatusEnum("status").notNull().default("completed"),
    amountCents: integer("amount_cents").notNull(),
    tenderedCents: integer("tendered_cents"),
    changeCents: integer("change_cents").notNull().default(0),
    referenceCode: text("reference_code"),
    splitGroup: integer("split_group"),
    processedBy: integer("processed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    paidAt: timestamp("paid_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("payments_order_idx").on(t.orderId),
    index("payments_shift_idx").on(t.shiftId),
  ]
);

export const refunds = pgTable(
  "refunds",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    paymentId: integer("payment_id").references(() => payments.id, {
      onDelete: "set null",
    }),
    amountCents: integer("amount_cents").notNull(),
    reason: text("reason").notNull(),
    restoreStock: boolean("restore_stock").notNull().default(true),
    approvedBy: integer("approved_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("refunds_order_idx").on(t.orderId)]
);

export const receipts = pgTable(
  "receipts",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    receiptNumber: text("receipt_number").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    printCount: integer("print_count").notNull().default(1),
    lastPrintedAt: timestamp("last_printed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("receipts_number_idx").on(t.receiptNumber),
    index("receipts_order_idx").on(t.orderId),
  ]
);

export const cashDrawerMovements = pgTable(
  "cash_drawer_movements",
  {
    id: serial("id").primaryKey(),
    shiftId: integer("shift_id")
      .notNull()
      .references(() => shifts.id, { onDelete: "cascade" }),
    type: cashMovementTypeEnum("type").notNull(),
    amountCents: integer("amount_cents").notNull(),
    reason: text("reason").notNull(),
    orderId: integer("order_id").references(() => orders.id, {
      onDelete: "set null",
    }),
    performedBy: integer("performed_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("cash_drawer_movements_shift_idx").on(t.shiftId)]
);

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: serial("id").primaryKey(),
    inventoryItemId: integer("inventory_item_id").references(
      () => inventoryItems.id,
      { onDelete: "cascade" }
    ),
    productId: integer("product_id").references(() => products.id, {
      onDelete: "cascade",
    }),
    orderId: integer("order_id").references(() => orders.id, {
      onDelete: "set null",
    }),
    movementType: stockMovementTypeEnum("movement_type").notNull(),
    quantityDelta: numeric("quantity_delta", {
      precision: 12,
      scale: 3,
    }).notNull(),
    notes: text("notes"),
    createdBy: integer("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("stock_movements_inventory_idx").on(t.inventoryItemId),
    index("stock_movements_product_idx").on(t.productId),
    index("stock_movements_order_idx").on(t.orderId),
  ]
);

export const loyaltyTransactions = pgTable(
  "loyalty_transactions",
  {
    id: serial("id").primaryKey(),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    orderId: integer("order_id").references(() => orders.id, {
      onDelete: "set null",
    }),
    pointsDelta: integer("points_delta").notNull(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("loyalty_tx_customer_idx").on(t.customerId)]
);

// ============================================================================
// 9. NOTIFICATIONS & AUDIT LOGS
// ============================================================================

export const notifications = pgTable(
  "notifications",
  {
    id: serial("id").primaryKey(),
    type: notificationTypeEnum("type").notNull(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    targetRole: userRoleEnum("target_role"),
    referenceType: text("reference_type"),
    referenceId: integer("reference_id"),
    isRead: boolean("is_read").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("notifications_unread_idx").on(t.isRead, t.createdAt)]
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>(),
    ipAddress: text("ip_address"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("audit_logs_entity_idx").on(t.entityType, t.entityId),
    index("audit_logs_created_at_idx").on(t.createdAt),
  ]
);
