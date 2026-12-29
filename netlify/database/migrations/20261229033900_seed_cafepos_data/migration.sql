-- CaféPOS Seed Data Migration (idempotent DML)

-- 1. Store Settings (singleton id = 1)
INSERT INTO "store_settings" (
  "id", "cafe_name", "address", "phone", "email", "currency", "timezone",
  "tax_enabled", "tax_rate", "tax_label", "tax_inclusive",
  "receipt_header_text", "receipt_footer_text",
  "receipt_show_logo", "receipt_show_tax_details", "receipt_show_order_number", "receipt_print_automatically",
  "notify_orders", "notify_low_stock", "notify_daily_reports", "notify_email", "notify_sound"
) VALUES (
  1, 'CaféPOS', '123 Coffee Street', '+1 (555) 123-4567', 'contact@cafepos.com', 'USD', 'America/New_York',
  true, 10.00, 'Sales Tax', false,
  'Thank you for your purchase!', 'Visit us again soon!',
  true, true, true, false,
  true, true, true, true, true
) ON CONFLICT ("id") DO NOTHING;

-- 2. Default Staff Users (password: "password123"; PINs: 1111/2222/3333/4444)
INSERT INTO "users" ("id", "name", "email", "password_hash", "pin_code_hash", "role", "avatar", "is_active") VALUES
  (1, 'Admin User',   'admin@cafesystem.com',   '$2b$10$HCnfo2woOUOL4zVbZ1AU4.Edqgs7VbFnk2lfP1cV1Jhg3uLGBzcZ6', '$2b$10$v8axeJP/2A8hdmX4ajuhM.Kgmzw6pY1r1Rfqs2EoGqhwoAgBh./hi', 'admin',   'https://i.pravatar.cc/150?img=1', true),
  (2, 'Cashier User', 'cashier@cafesystem.com', '$2b$10$HCnfo2woOUOL4zVbZ1AU4.Edqgs7VbFnk2lfP1cV1Jhg3uLGBzcZ6', '$2b$10$d0qIhLh.FU5GSkarjYOL/.7yWw.5kaO9c9TQgbvk2l719vFVRGeCq', 'cashier', 'https://i.pravatar.cc/150?img=2', true),
  (3, 'Waiter User',  'waiter@cafesystem.com',  '$2b$10$HCnfo2woOUOL4zVbZ1AU4.Edqgs7VbFnk2lfP1cV1Jhg3uLGBzcZ6', '$2b$10$JoCs.TpuR4hd9EKPDyg2V.aQfgOTqa6ndFiMWZzUXRZDw5mdVba2e', 'waiter',  'https://i.pravatar.cc/150?img=3', true),
  (4, 'Barista KDS',  'kitchen@cafesystem.com', '$2b$10$HCnfo2woOUOL4zVbZ1AU4.Edqgs7VbFnk2lfP1cV1Jhg3uLGBzcZ6', '$2b$10$SjF9Qs./pSMIImugcxEVIup8vmmA.1Kg/qP3bSbv2v27DFRn/xFjG', 'kitchen', 'https://i.pravatar.cc/150?img=4', true)
ON CONFLICT ("email") DO NOTHING;

-- 3. Categories (matches the 5 categories from cafepos-system.netlify.app)
INSERT INTO "categories" ("id", "name", "icon", "color", "prep_station", "sort_order", "is_active") VALUES
  (1, 'Hot Drinks',  'coffee',      '#e57373', 'bar',     1, true),
  (2, 'Cold Drinks', 'glass-water', '#64b5f6', 'bar',     2, true),
  (3, 'Pastries',    'cake',        '#ffb74d', 'pastry',  3, true),
  (4, 'Sandwiches',  'sandwich',    '#81c784', 'kitchen', 4, true),
  (5, 'Desserts',    'ice-cream',   '#ba68c8', 'pastry',  5, true)
ON CONFLICT ("name") DO NOTHING;

-- 4. Products (matches all 12 products from cafepos-system.netlify.app)
INSERT INTO "products" ("id", "category_id", "sku", "name", "description", "price_cents", "cost_price_cents", "in_stock", "track_stock", "stock_qty", "low_stock_threshold", "is_active") VALUES
  (1,  1, 'HD-ESP', 'Espresso',          'Rich and bold single or double shot espresso',             250,  65, true, false,  0, 10, true),
  (2,  1, 'HD-CAP', 'Cappuccino',        'Espresso topped with steamed milk and creamy foam',        350,  95, true, false,  0, 10, true),
  (3,  1, 'HD-LAT', 'Latte',             'Smooth espresso blended with silky steamed milk',          380, 105, true, false,  0, 10, true),
  (4,  2, 'CD-ICE', 'Iced Coffee',       'Chilled brewed coffee served over ice',                    320,  80, true, false,  0, 10, true),
  (5,  2, 'CD-FRP', 'Frappe',            'Blended iced coffee drink topped with whipped cream',      450, 130, true, false,  0, 10, true),
  (6,  3, 'PT-CRO', 'Croissant',         'Flaky, buttery French-style baked croissant',              280, 100, true, true,  40, 10, true),
  (7,  3, 'PT-PAC', 'Pain au Chocolat',  'Flaky pastry filled with rich dark chocolate',             320, 115, true, true,  35, 10, true),
  (8,  4, 'SW-CLB', 'Club Sandwich',     'Triple-decker toasted sandwich with chicken and greens',   650, 260, true, true,  20,  5, true),
  (9,  4, 'SW-VEG', 'Veggie Sandwich',   'Fresh seasonal vegetables and herb spread on artisan bread', 580, 210, true, true,  20,  5, true),
  (10, 5, 'DS-CHK', 'Chocolate Cake',    'Moist layered dark chocolate sponge cake',                 480, 175, true, true,  16,  5, true),
  (11, 5, 'DS-CHS', 'Cheesecake',        'Creamy New York style cheesecake with berry compote',      520, 195, true, true,  14,  5, true),
  (12, 5, 'DS-TIR', 'Tiramisu',          'Classic espresso-soaked ladyfingers and mascarpone cream', 450, 165, true, true,  18,  5, true)
ON CONFLICT ("sku") DO NOTHING;

-- 5. Product Variants
INSERT INTO "product_variants" ("id", "product_id", "name", "price_delta_cents", "sku_suffix", "is_default", "is_active") VALUES
  (1,  1, 'Single',   0, 'SGL', true,  true),
  (2,  1, 'Double', 100, 'DBL', false, true),
  (3,  2, 'Small',    0, 'SM',  true,  true),
  (4,  2, 'Medium',  50, 'MD',  false, true),
  (5,  2, 'Large',  100, 'LG',  false, true),
  (6,  3, 'Small',    0, 'SM',  true,  true),
  (7,  3, 'Medium',  50, 'MD',  false, true),
  (8,  3, 'Large',  100, 'LG',  false, true),
  (9,  4, 'Small',    0, 'SM',  true,  true),
  (10, 4, 'Medium',  50, 'MD',  false, true),
  (11, 4, 'Large',  100, 'LG',  false, true),
  (12, 5, 'Small',    0, 'SM',  true,  true),
  (13, 5, 'Medium',  50, 'MD',  false, true),
  (14, 5, 'Large',  100, 'LG',  false, true)
ON CONFLICT DO NOTHING;

-- 6. Modifier Groups & Modifiers (Add-ons & Drink Customizations)
INSERT INTO "modifier_groups" ("id", "name", "selection_type", "is_required", "min_select", "max_select") VALUES
  (1, 'Milk Options', 'single',   false, 0, 1),
  (2, 'Sugar Level',  'single',   false, 0, 1),
  (3, 'Add-ons',      'multiple', false, 0, 3)
ON CONFLICT DO NOTHING;

INSERT INTO "modifiers" ("id", "group_id", "name", "price_delta_cents", "is_available") VALUES
  (1, 1, 'Whole Milk',           0, true),
  (2, 1, 'Oat Milk',            80, true),
  (3, 1, 'Almond Milk',         80, true),
  (4, 2, 'Normal Sugar',         0, true),
  (5, 2, 'Less Sugar',           0, true),
  (6, 2, 'No Sugar',             0, true),
  (7, 3, 'Extra Espresso Shot', 100, true),
  (8, 3, 'Whipped Cream',        50, true),
  (9, 3, 'Caramel Drizzle',      50, true)
ON CONFLICT DO NOTHING;

INSERT INTO "product_modifier_groups" ("product_id", "modifier_group_id", "sort_order") VALUES
  (1, 2, 1), (1, 3, 2),
  (2, 1, 1), (2, 2, 2), (2, 3, 3),
  (3, 1, 1), (3, 2, 2), (3, 3, 3),
  (4, 1, 1), (4, 2, 2), (4, 3, 3),
  (5, 1, 1), (5, 2, 2), (5, 3, 3)
ON CONFLICT DO NOTHING;

-- 7. Raw Inventory Items & Recipes (for Drink Stock Deduction)
INSERT INTO "inventory_items" ("id", "name", "sku", "unit", "current_qty", "min_threshold", "cost_per_unit_cents", "supplier_name") VALUES
  (1, 'House Espresso Beans', 'INV-BEAN-01', 'g',   5000.000, 500.000,  4, 'Roastery Co.'),
  (2, 'Whole Fresh Milk',     'INV-MILK-01', 'ml', 10000.000, 1500.000, 1, 'Dairy Valley'),
  (3, 'Takeaway Cup 12oz',    'INV-CUP-12',  'pcs',  500.000,  50.000, 12, 'EcoPack')
ON CONFLICT ("sku") DO NOTHING;

INSERT INTO "product_recipes" ("id", "product_id", "variant_id", "inventory_item_id", "qty_used") VALUES
  (1, 1, NULL, 1, 18.000),
  (2, 2, NULL, 1, 18.000),
  (3, 2, NULL, 2, 150.000),
  (4, 3, NULL, 1, 18.000),
  (5, 3, NULL, 2, 220.000),
  (6, 4, NULL, 1, 18.000),
  (7, 5, NULL, 1, 18.000),
  (8, 5, NULL, 2, 180.000)
ON CONFLICT DO NOTHING;

-- 8. Floor Tables
INSERT INTO "cafe_tables" ("id", "table_number", "zone", "capacity", "status", "is_active") VALUES
  (1, '1',  'Main Floor', 2, 'available', true),
  (2, '2',  'Main Floor', 4, 'available', true),
  (3, '3',  'Main Floor', 4, 'available', true),
  (4, '4',  'Window',     2, 'available', true),
  (5, '5',  'Window',     4, 'available', true),
  (6, '6',  'Patio',      6, 'available', true)
ON CONFLICT ("table_number") DO NOTHING;

-- 9. Sample Promotions
INSERT INTO "promotions" ("id", "code", "name", "discount_type", "discount_value", "min_order_cents", "max_discount_cents", "is_active") VALUES
  (1, 'COFFEE10', 'Morning Coffee 10% Off', 'percentage',   10,  500, 1000, true),
  (2, 'WELCOME5', '$5 Off Orders $20+',     'fixed_amount', 500, 2000, NULL, true)
ON CONFLICT ("code") DO NOTHING;

-- 10. Sample Customer
INSERT INTO "customers" ("id", "name", "phone", "email", "loyalty_points") VALUES
  (1, 'Alex Morgan', '+1-555-0199', 'alex.morgan@example.com', 120)
ON CONFLICT ("phone") DO NOTHING;

-- Sync sequences past explicit seeded IDs
SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 1));
SELECT setval(pg_get_serial_sequence('categories', 'id'), COALESCE((SELECT MAX(id) FROM categories), 1));
SELECT setval(pg_get_serial_sequence('products', 'id'), COALESCE((SELECT MAX(id) FROM products), 1));
SELECT setval(pg_get_serial_sequence('product_variants', 'id'), COALESCE((SELECT MAX(id) FROM product_variants), 1));
SELECT setval(pg_get_serial_sequence('modifier_groups', 'id'), COALESCE((SELECT MAX(id) FROM modifier_groups), 1));
SELECT setval(pg_get_serial_sequence('modifiers', 'id'), COALESCE((SELECT MAX(id) FROM modifiers), 1));
SELECT setval(pg_get_serial_sequence('inventory_items', 'id'), COALESCE((SELECT MAX(id) FROM inventory_items), 1));
SELECT setval(pg_get_serial_sequence('product_recipes', 'id'), COALESCE((SELECT MAX(id) FROM product_recipes), 1));
SELECT setval(pg_get_serial_sequence('cafe_tables', 'id'), COALESCE((SELECT MAX(id) FROM cafe_tables), 1));
SELECT setval(pg_get_serial_sequence('promotions', 'id'), COALESCE((SELECT MAX(id) FROM promotions), 1));
SELECT setval(pg_get_serial_sequence('customers', 'id'), COALESCE((SELECT MAX(id) FROM customers), 1));
