# System Analysis, Complete ERD, & Extended Process Flows — CaféPOS

## 1. Analysis of `cafepos-system.netlify.app`

The **CaféPOS v1.0.0** frontend (`https://cafepos-system.netlify.app`) is a React + Vite SPA that previously ran **100% client-side** without a backend API, persistent database, or SPA fallback routing.

### Findings & Gaps Addressed

| Area | Existing Frontend Behavior | Gaps / Issues Found | New Backend & Database Solution |
|---|---|---|---|
| **Persistence & API** | Data held in memory only (lost on reload); orders randomly seeded (`ORD1001`–`ORD1010`). | No `/api/*` endpoints; created orders and saved settings vanish on refresh. | Netlify Functions (`/api/*`) + Netlify Database PostgreSQL + Drizzle ORM + idempotent seed migrations. |
| **SPA Routing** | No `_redirects` or rewrite rules configured. | Direct reload on sub-routes (e.g., `/orders`) returns `404 Page not found`. | `netlify.toml` configured with clean separation for `/api/*` alongside SPA fallback compatibility. |
| **Auth & Security** | Client-side demo quick-login (`admin@cafesystem.com`, `cashier@...`, `waiter@...`). | No password hashing, verified tokens, revocable sessions, or backend RBAC. | JWT (`jose`) + DB-backed `sessions` table (active revocation) + `bcryptjs` + RBAC (`admin`, `cashier`, `waiter`, `kitchen`) + fast POS PIN login. |
| **Variants & Modifiers** | Variants (`Single/Double`, `Small/Medium/Large`) editable in `/products`, but not selectable in `/pos`. | Variant pricing not stored on `order_items`; no add-ons (Oat Milk, Extra Shot, Sugar Level). | `product_variants`, `modifier_groups`, `modifiers`, `product_modifier_groups`, and `order_item_modifiers`. |
| **Inventory & Stock** | Only boolean `inStock`, even though `/settings` includes a *Low Stock Alerts* toggle. | No stock quantities, raw ingredients/recipes, or stock movement history. | `products.track_stock` & `stock_qty`, `inventory_items`, `product_recipes`, `stock_movements`, and automatic low-stock notifications. |
| **Tables & Dine-In** | `Table Number` is a free-text input. | No table statuses (`available`, `occupied`, `reserved`, `cleaning`), capacity, zone, or table transfers. | `cafe_tables` table + `POST /api/tables/transfer` + auto-occupy/release during the order lifecycle. |
| **Open Tab & Split Bill** | Checkout immediately triggers `Complete Order` with a single `paymentMethod` string. | No *pay later* (open tab), adding items to active orders, or split/multi-method payments. | Decoupled `order.status` & `order.payment_status` (`unpaid`/`partial`/`paid`), `split_group` on `order_items` & `payments`, `/items` & `/payments` endpoints. |
| **Kitchen Display (KDS)** | Only one global order status. | Barista/kitchen staff lack station-based queues (`bar`, `kitchen`, `pastry`) and item-level prep tracking. | `categories.prep_station`, `order_items.prep_status`, `/api/kitchen/queue` & `PATCH /api/kitchen/items/:itemId` with auto-sync to parent order status. |
| **Shifts & Cash Drawer** | Not implemented. | Cannot track opening float, cash-in/cash-out (*petty cash*), or cash variance (*Z-Report*). | `shifts` & `cash_drawer_movements` tables with `expected_cash` vs `actual_cash` (`variance`) reconciliation. |
| **Customers & Promos** | Name, phone, and address stored as plain strings per order. | No customer directory, loyalty points, or promo/voucher codes. | `customers`, `loyalty_transactions`, and `promotions` (min order, usage limits, validity dates, percentage/fixed discounts). |
| **Void, Refund & Receipts** | No refund history, cancel reasons, or persisted receipt snapshots. | Cancelling or refunding does not restore stock or log an audit trail. | `refunds`, `receipts` (JSONB snapshot + print counter), and `audit_logs`. |
| **Settings & Filter Bug** | Saving Settings does not affect POS tax (hardcoded `10%`); `/orders` `Filters` button crashes. | Tax inclusive/exclusive & currency settings are inactive. | Singleton `store_settings` read dynamically by `order-engine`; `GET /api/orders` provides safe query filtering. |

---

## 2. Complete Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    users ||--o{ sessions : "has"
    users ||--o{ shifts : "opens_or_closes"
    users ||--o{ orders : "handles_as_cashier_or_waiter"
    users ||--o{ payments : "processes"
    users ||--o{ refunds : "approves"
    users ||--o{ cash_drawer_movements : "performs"
    users ||--o{ stock_movements : "records"
    users ||--o{ audit_logs : "generates"
    users ||--o{ store_settings : "updates"

    categories ||--o{ products : "contains"
    products ||--o{ product_variants : "has"
    products ||--o{ product_modifier_groups : "links"
    modifier_groups ||--o{ product_modifier_groups : "links"
    modifier_groups ||--o{ modifiers : "contains"

    products ||--o{ product_recipes : "uses"
    product_variants ||--o{ product_recipes : "overrides"
    inventory_items ||--o{ product_recipes : "consumed_by"
    inventory_items ||--o{ stock_movements : "tracks"
    products ||--o{ stock_movements : "tracks"

    cafe_tables ||--o{ orders : "assigned_to"
    customers ||--o{ orders : "places"
    customers ||--o{ loyalty_transactions : "earns_or_redeems"
    promotions ||--o{ orders : "applied_to"
    shifts ||--o{ orders : "belongs_to"
    shifts ||--o{ payments : "collects"
    shifts ||--o{ cash_drawer_movements : "logs"

    orders ||--o{ order_items : "contains"
    orders ||--o{ payments : "settled_by"
    orders ||--o{ refunds : "refunded_via"
    orders ||--o{ receipts : "prints"
    orders ||--o{ stock_movements : "triggers"
    orders ||--o{ cash_drawer_movements : "records"
    orders ||--o{ loyalty_transactions : "awards"

    order_items ||--o{ order_item_modifiers : "customized_with"
    products ||--o{ order_items : "ordered_as"
    product_variants ||--o{ order_items : "selected_variant"
    modifiers ||--o{ order_item_modifiers : "selected_modifier"
    payments ||--o{ refunds : "reverses"

    users {
        serial id PK
        text name
        text email UK
        text password_hash
        text pin_code_hash
        enum role "admin|cashier|waiter|kitchen"
        text avatar
        boolean is_active
        timestamptz created_at
        timestamptz updated_at
    }

    sessions {
        uuid id PK
        int user_id FK
        text token_hash UK
        timestamptz expires_at
        timestamptz created_at
    }

    store_settings {
        int id PK "singleton=1"
        text cafe_name
        text address
        text phone
        text email
        text currency
        text timezone
        boolean tax_enabled
        numeric tax_rate
        text tax_label
        boolean tax_inclusive
        text receipt_header_text
        text receipt_footer_text
        boolean receipt_show_logo
        boolean receipt_show_tax_details
        boolean receipt_show_order_number
        boolean receipt_print_automatically
        boolean notify_orders
        boolean notify_low_stock
        boolean notify_daily_reports
        boolean notify_email
        boolean notify_sound
        int updated_by FK
        timestamptz updated_at
    }

    categories {
        serial id PK
        text name UK
        text icon
        text color
        enum prep_station "bar|kitchen|pastry"
        int sort_order
        boolean is_active
    }

    products {
        serial id PK
        int category_id FK
        text sku UK
        text name
        text description
        int price_cents
        int cost_price_cents
        text image_url
        boolean in_stock
        boolean track_stock
        int stock_qty
        int low_stock_threshold
        boolean is_active
    }

    product_variants {
        serial id PK
        int product_id FK
        text name
        int price_delta_cents
        text sku_suffix
        boolean is_default
        boolean is_active
    }

    modifier_groups {
        serial id PK
        text name
        enum selection_type "single|multiple"
        boolean is_required
        int min_select
        int max_select
    }

    modifiers {
        serial id PK
        int group_id FK
        text name
        int price_delta_cents
        boolean is_available
    }

    product_modifier_groups {
        int product_id PK,FK
        int modifier_group_id PK,FK
        int sort_order
    }

    inventory_items {
        serial id PK
        text name
        text sku UK
        text unit
        numeric current_qty
        numeric min_threshold
        int cost_per_unit_cents
        text supplier_name
    }

    product_recipes {
        serial id PK
        int product_id FK
        int variant_id FK
        int inventory_item_id FK
        numeric qty_used
    }

    stock_movements {
        serial id PK
        int inventory_item_id FK
        int product_id FK
        int order_id FK
        enum movement_type "sale|restock|waste|adjustment|refund_restore"
        numeric quantity_delta
        text notes
        int created_by FK
        timestamptz created_at
    }

    cafe_tables {
        serial id PK
        text table_number UK
        text zone
        int capacity
        enum status "available|occupied|reserved|cleaning"
        int current_order_id
        boolean is_active
    }

    customers {
        serial id PK
        text name
        text phone UK
        text email UK
        text default_address
        int loyalty_points
        int total_spent_cents
        int visits_count
    }

    loyalty_transactions {
        serial id PK
        int customer_id FK
        int order_id FK
        int points_delta
        text reason
        timestamptz created_at
    }

    promotions {
        serial id PK
        text code UK
        text name
        enum discount_type "percentage|fixed_amount"
        int discount_value
        int min_order_cents
        int max_discount_cents
        int usage_limit
        int used_count
        timestamptz starts_at
        timestamptz ends_at
        boolean is_active
    }

    shifts {
        serial id PK
        int opened_by FK
        int closed_by FK
        enum status "open|closed"
        int opening_cash_cents
        int expected_cash_cents
        int actual_cash_cents
        int variance_cents
        timestamptz opened_at
        timestamptz closed_at
    }

    cash_drawer_movements {
        serial id PK
        int shift_id FK
        enum type "cash_in|cash_out|sale_cash|refund_cash"
        int amount_cents
        text reason
        int order_id FK
        int performed_by FK
        timestamptz created_at
    }

    orders {
        serial id PK
        text order_number UK
        enum order_type "dine-in|takeaway|delivery"
        enum status "pending|preparing|ready|served|completed|cancelled"
        enum payment_status "unpaid|partial|paid|refunded"
        int table_id FK
        text table_number
        int customer_id FK
        int shift_id FK
        int promotion_id FK
        int cashier_id FK
        int waiter_id FK
        int subtotal_cents
        int discount_cents
        numeric tax_rate
        boolean tax_inclusive
        int tax_cents
        int total_cents
        int paid_cents
        timestamptz created_at
    }

    order_items {
        serial id PK
        int order_id FK
        int product_id FK
        int variant_id FK
        text product_name
        text variant_name
        enum prep_station "bar|kitchen|pastry"
        enum prep_status "pending|preparing|ready|served|cancelled"
        int quantity
        int unit_price_cents
        int modifiers_total_cents
        int line_total_cents
        text note
        int split_group
    }

    order_item_modifiers {
        serial id PK
        int order_item_id FK
        int modifier_id FK
        text modifier_name
        int price_delta_cents
    }

    payments {
        serial id PK
        int order_id FK
        int shift_id FK
        enum method "cash|card|mobile"
        enum status "pending|completed|failed|refunded"
        int amount_cents
        int tendered_cents
        int change_cents
        text reference_code
        int split_group
        int processed_by FK
        timestamptz paid_at
    }

    refunds {
        serial id PK
        int order_id FK
        int payment_id FK
        int amount_cents
        text reason
        boolean restore_stock
        int approved_by FK
        timestamptz created_at
    }

    receipts {
        serial id PK
        int order_id FK
        text receipt_number UK
        jsonb payload
        int print_count
        timestamptz last_printed_at
    }

    notifications {
        serial id PK
        enum type "new_order|low_stock|order_ready|shift_alert|daily_report|system"
        text title
        text message
        enum target_role
        text reference_type
        int reference_id
        boolean is_read
        timestamptz created_at
    }

    audit_logs {
        serial id PK
        int user_id FK
        text action
        text entity_type
        text entity_id
        jsonb details
        text ip_address
        timestamptz created_at
    }
```

---

## 3. Extended Process Flows

### A. POS Order, Open Tab (Dine-In), KDS, & Split Payment Flow
```mermaid
flowchart LR
    A["1. Select Product, Variant & Modifiers"] --> B["2. Validate & Deduct Stock + Recipes"]
    B --> C["3. Apply Promo & Dynamic Tax (store_settings)"]
    C --> D{"4. Payment Mode?"}
    D -->|"Pay Later (Dine-In Open Tab)"| E["Order: pending | Payment: unpaid | Table: occupied"]
    D -->|"Pay Now / Split Payment"| F["Record Payments + Cash Drawer + Loyalty + Receipt"]
    E --> G["Add More Items (POST /orders/:id/items)"]
    G --> H["Settle / Split Bill (POST /orders/:id/payments)"]
    E --> I["Kitchen / Barista Queue (KDS /api/kitchen/queue)"]
    F --> I
    I -->|"Items ready -> Order ready"| J["Notify Waiter & Complete Order"]
    J --> K["Table -> cleaning -> available"]
```

### B. Shift & Cash Drawer Reconciliation Flow (Z-Report)
```mermaid
flowchart LR
    S1["Open Shift (POST /api/shifts/open)"] --> S2["Opening Float (opening_cash)"]
    S2 --> S3["Automatic Cash Sales (sale_cash)"]
    S2 --> S4["Manual Cash In / Out (cash_in / cash_out)"]
    S2 --> S5["Cash Refunds (refund_cash)"]
    S3 --> S6["Close Shift (POST /api/shifts/:id/close)"]
    S4 --> S6
    S5 --> S6
    S6 --> S7["Compute Expected vs Actual Cash -> Alert if Variance != 0"]
```

### C. Void / Cancel, Refund, & Stock Restoration Flow
```mermaid
flowchart LR
    V1{"Order Status?"} -->|"Not Completed Yet"| V2["Cancel Order (POST /api/orders/:id/cancel)"]
    V2 --> V3["Restore Product Stock + Free Table + Audit Log"]
    V1 -->|"Already Paid / Completed"| V4["Admin Refund (POST /api/orders/:id/refund)"]
    V4 --> V5["Record Refund + Cash Movement + Optional Restore Stock + Audit Log"]
```

---

## 4. Backend API Endpoint Summary

- **Health & Auth**: `GET /api/health`, `POST /api/auth/login` (email/password or PIN), `POST /api/auth/logout`, `GET /api/auth/me`
- **Users & Settings**: `GET/POST /api/users`, `PATCH/DELETE /api/users/:id`, `GET/PUT /api/settings`
- **Catalog & Modifiers**: `GET/POST /api/categories`, `PATCH/DELETE /api/categories/:id`, `GET/POST /api/products`, `GET/PATCH/DELETE /api/products/:id`, `GET/POST /api/modifiers/groups`
- **POS & Orders**: `GET/POST /api/orders`, `GET /api/orders/:id`, `PATCH /api/orders/:id/status`, `POST /api/orders/:id/items`, `POST /api/orders/:id/payments`, `POST /api/orders/:id/cancel`, `POST /api/orders/:id/refund`, `GET /api/orders/:id/receipt`, `POST /api/orders/:id/receipt/print`
- **Kitchen Display (KDS)**: `GET /api/kitchen/queue`, `PATCH /api/kitchen/items/:itemId`
- **Floor Tables**: `GET/POST /api/tables`, `PATCH /api/tables/:id`, `POST /api/tables/transfer`
- **Inventory**: `GET/POST /api/inventory`, `POST /api/inventory/adjust`, `GET /api/inventory/movements`
- **Shifts & Cash Drawer**: `GET /api/shifts`, `GET /api/shifts/current`, `POST /api/shifts/open`, `POST /api/shifts/:id/cash-movement`, `POST /api/shifts/:id/close`
- **Customers & Promotions**: `GET/POST /api/customers`, `PATCH /api/customers/:id`, `GET /api/customers/:id/loyalty`, `GET/POST /api/promotions`, `POST /api/promotions/validate`, `PATCH /api/promotions/:id`
- **Reports, Notifications & Cron**: `GET /api/reports/dashboard`, `GET /api/reports/sales` (JSON/CSV), `GET /api/reports/audit-logs`, `GET /api/notifications`, `PATCH /api/notifications/:id/read`, `POST /api/notifications/read-all`, `daily-summary` (scheduled UTC `0 23 * * *`)
