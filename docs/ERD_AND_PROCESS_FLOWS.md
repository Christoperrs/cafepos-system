# Analisis Sistem, ERD Lengkap, & Pengembangan Flow Proses — CaféPOS

## 1. Hasil Analisis Aplikasi `cafepos-system.netlify.app`

Aplikasi frontend **CaféPOS v1.0.0** (`https://cafepos-system.netlify.app`) merupakan SPA React + Vite yang sebelumnya berjalan **100% client-side** tanpa backend, database persisten, maupun konfigurasi SPA fallback.

### Temuan & Celah Sistem Eksisting
| Area | Kondisi Eksisting di Frontend | Masalah / Celah yang Ditemukan | Solusi di Backend & Database Baru |
|---|---|---|---|
| **Persistensi & API** | Data tersimpan di memori (hilang saat reload), orders di-seed acak (`ORD1001`–`ORD1010`). | Tidak ada API `/api/*`, data pesanan & pengaturan hilang saat refresh. | Netlify Functions (`/api/*`) + Netlify Database PostgreSQL + Drizzle ORM + migrasi seed idempoten. |
| **SPA Routing** | Tidak ada `_redirects` / rewrite rule. | Reload langsung di `/orders` menghasilkan `404 Page not found`. | Konfigurasi `netlify.toml` + pemisahan `/api/*` agar aman terhadap SPA fallback. |
| **Auth & Keamanan** | Login demo client-side (`admin@cafesystem.com`, `cashier@...`, `waiter@...`). | Tidak ada password hashing, token terverifikasi, sesi revocable, atau RBAC backend. | JWT (`jose`) + tabel `sessions` (revokasi aktif) + `bcryptjs` + RBAC (`admin`, `cashier`, `waiter`, `kitchen`) + login PIN cepat. |
| **Varian & Modifier** | Varian (`Single/Double`, `Small/Medium/Large`) bisa diedit di `/products`, tapi tidak dipilih saat checkout di `/pos`. | Harga varian tidak tercatat pada `order_items`, belum ada add-on (Oat Milk, Extra Shot, Less Sugar). | Tabel `product_variants`, `modifier_groups`, `modifiers`, `product_modifier_groups`, `order_item_modifiers`. |
| **Inventaris & Stok** | Hanya boolean `inStock` padahal `/settings` punya toggle *Low Stock Alerts*. | Tidak ada jumlah stok barang jadi, stok bahan baku, resep minuman, atau log mutasi stok. | `products.track_stock` & `stock_qty`, `inventory_items`, `product_recipes`, `stock_movements`, serta notifikasi otomatis stok menipis. |
| **Meja & Dine-In** | `Table Number` hanya input teks bebas. | Tidak ada status meja (`available`, `occupied`, `reserved`, `cleaning`), kapasitas, zona, maupun pindah meja. | Tabel `cafe_tables` + endpoint `POST /api/tables/transfer` + auto-occupy/release saat order dibuat/selesai. |
| **Open Tab & Split Bill** | Checkout langsung `Complete Order` dengan satu `paymentMethod` string. | Tidak mendukung *bayar nanti* (*open tab* meja), tambah item ke order berjalan, atau bayar patungan/multi-metode. | Pemisahan `order.status` dan `order.payment_status` (`unpaid`/`partial`/`paid`), `split_group` di `order_items` & `payments`, endpoint `/items` & `/payments`. |
| **Kitchen Display (KDS)** | Hanya ada satu status order global. | Barista/dapur tidak memiliki antrean per stasiun (`bar`, `kitchen`, `pastry`) dan status persiapan per item. | `categories.prep_station`, `order_items.prep_status`, endpoint `/api/kitchen/queue` & `PATCH /api/kitchen/items/:itemId` dengan auto-sync status order. |
| **Shift & Laci Kas** | Tidak ada konsep buka/tutup shift kasir. | Tidak bisa melacak modal awal kas, kas masuk/keluar (*petty cash*), maupun selisih kas (*Z-Report*). | Tabel `shifts` & `cash_drawer_movements` + perhitungan `expected_cash` vs `actual_cash` (`variance`). |
| **Pelanggan & Promo** | Nama, HP, alamat disalin sebagai teks per order. | Tidak ada direktori pelanggan, poin loyalitas, maupun kode promo/diskon. | Tabel `customers`, `loyalty_transactions`, dan `promotions` (validasi min order, batas pakai, periode, persen/nominal). |
| **Void, Refund & Struk** | Tidak ada riwayat refund, alasan pembatalan, atau snapshot struk. | Pembatalan order setelah dibayar/diproses tidak mengembalikan stok atau mencatat audit. | Tabel `refunds`, `receipts` (snapshot JSONB + print counter), dan `audit_logs`. |
| **Settings & Filter Bug** | Simpan Settings tidak memengaruhi pajak POS (hardcoded `10%`); tombol `Filters` di `/orders` crash. | Pengaturan pajak inklusif/eksklusif & mata uang tidak aktif. | `store_settings` singleton dibaca langsung oleh `order-engine` saat kalkulasi; `GET /api/orders` menyediakan filter lengkap yang aman. |

---

## 2. Entity Relationship Diagram (ERD) Lengkap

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

## 3. Flow Proses Baru yang Ditambahkan & Dikembangkan

### A. Flow Order POS, Open Tab, KDS, & Split Payment
```mermaid
flowchart LR
    A["1. Pilih Produk, Varian & Modifier"] --> B["2. Validasi Stok & Resep"]
    B --> C["3. Terapkan Promo & Pajak Dinamis (store_settings)"]
    C --> D{"4. Tipe Bayar?"}
    D -->|"Pay Later (Dine-in Open Tab)"| E["Order: pending | Payment: unpaid | Meja: occupied"]
    D -->|"Pay Now / Split Payment"| F["Catat Payments + Cash Drawer + Loyalty + Receipt"]
    E --> G["Tambah Item Tambahan (POST /orders/:id/items)"]
    G --> H["Pelunasan / Split Bill (POST /orders/:id/payments)"]
    E --> I["Antrean Dapur / Barista (KDS /api/kitchen/queue)"]
    F --> I
    I -->|"Item ready -> Order ready"| J["Notifikasi Waiter & Complete Order"]
    J --> K["Meja -> cleaning -> available"]
```

### B. Flow Shift & Rekonsiliasi Laci Kas (Z-Report)
```mermaid
flowchart LR
    S1["Buka Shift (POST /api/shifts/open)"] --> S2["Modal Awal Kas (opening_cash)"]
    S2 --> S3["Penjualan Tunai Otomatis (sale_cash)"]
    S2 --> S4["Kas Masuk / Keluar Manual (cash_in / cash_out)"]
    S2 --> S5["Refund Tunai (refund_cash)"]
    S3 --> S6["Tutup Shift (POST /api/shifts/:id/close)"]
    S4 --> S6
    S5 --> S6
    S6 --> S7["Hitung Expected vs Actual Cash -> Variance Alert jika != 0"]
```

### C. Flow Pembatalan (Void), Refund, & Pengembalian Stok
```mermaid
flowchart LR
    V1{"Status Order?"} -->|"Belum Completed"| V2["Cancel Order (POST /api/orders/:id/cancel)"]
    V2 --> V3["Kembalikan Stok Produk + Bebaskan Meja + Audit Log"]
    V1 -->|"Sudah Paid / Completed"| V4["Refund oleh Admin (POST /api/orders/:id/refund)"]
    V4 --> V5["Catat Refund + Cash Movement + Opsional Restore Stok + Audit Log"]
```

---

## 4. Ringkasan Endpoint Backend API

- **Health & Auth**: `GET /api/health`, `POST /api/auth/login` (email/password atau PIN), `POST /api/auth/logout`, `GET /api/auth/me`
- **Users & Settings**: `GET/POST /api/users`, `PATCH/DELETE /api/users/:id`, `GET/PUT /api/settings`
- **Catalog & Modifiers**: `GET/POST /api/categories`, `PATCH/DELETE /api/categories/:id`, `GET/POST /api/products`, `GET/PATCH/DELETE /api/products/:id`, `GET/POST /api/modifiers/groups`
- **POS & Orders**: `GET/POST /api/orders`, `GET /api/orders/:id`, `PATCH /api/orders/:id/status`, `POST /api/orders/:id/items`, `POST /api/orders/:id/payments`, `POST /api/orders/:id/cancel`, `POST /api/orders/:id/refund`, `GET /api/orders/:id/receipt`, `POST /api/orders/:id/receipt/print`
- **Kitchen Display (KDS)**: `GET /api/kitchen/queue`, `PATCH /api/kitchen/items/:itemId`
- **Floor Tables**: `GET/POST /api/tables`, `PATCH /api/tables/:id`, `POST /api/tables/transfer`
- **Inventory**: `GET/POST /api/inventory`, `POST /api/inventory/adjust`, `GET /api/inventory/movements`
- **Shifts & Cash Drawer**: `GET /api/shifts`, `GET /api/shifts/current`, `POST /api/shifts/open`, `POST /api/shifts/:id/cash-movement`, `POST /api/shifts/:id/close`
- **Customers & Promotions**: `GET/POST /api/customers`, `PATCH /api/customers/:id`, `GET /api/customers/:id/loyalty`, `GET/POST /api/promotions`, `POST /api/promotions/validate`, `PATCH /api/promotions/:id`
- **Reports, Notifications & Cron**: `GET /api/reports/dashboard`, `GET /api/reports/sales` (JSON/CSV), `GET /api/reports/audit-logs`, `GET /api/notifications`, `PATCH /api/notifications/:id/read`, `POST /api/notifications/read-all`, `daily-summary` (scheduled UTC `0 23 * * *`)
