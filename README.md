# CaféPOS Backend & Database (`cafepos-system`)

Backend API dan skema database PostgreSQL untuk sistem **CaféPOS** berbasis **Netlify Functions** (`.mts`), **Netlify Database** (`@netlify/database`), dan **Drizzle ORM**.

## Teknologi Utama
- **Runtime**: Netlify Functions (TypeScript ESM `.mts`)
- **Database**: Netlify Database (Managed PostgreSQL) + `drizzle-orm/netlify-db`
- **Validasi & Keamanan**: `zod`, `jose` (JWT HS256), `bcryptjs` (password & PIN hashing), DB-backed `sessions`, dan `audit_logs`
- **Pengujian**: Vitest + `@netlify/database-dev` (in-memory PostgreSQL untuk integration tests)

## Struktur Direktori
```text
cafepos-system/
├── db/
│   ├── schema.ts                          # 21 tabel PostgreSQL + enums + indexes
│   └── index.ts                           # Singleton Drizzle client
├── netlify/
│   ├── database/migrations/
│   │   ├── 20261229033800_init_cafepos_schema/
│   │   └── 20261229033900_seed_cafepos_data/
│   └── functions/                         # Serverless REST API endpoints
├── server/
│   ├── auth.ts, env.ts, http.ts, money.ts
│   └── services/order-engine.ts           # Transactional POS engine
├── docs/ERD_AND_PROCESS_FLOWS.md          # Analisis, ERD lengkap, & flow tambahan
├── tests/api.integration.test.ts          # Integration tests end-to-end
├── drizzle.config.ts
└── netlify.toml
```

## Menjalankan Secara Lokal
```bash
npm install
npm test                # Menjalankan seluruh integration tests terhadap PostgreSQL lokal
npm run typecheck       # Verifikasi TypeScript
netlify dev             # Menjalankan server lokal Netlify + local DB
netlify database migrations apply   # Menerapkan migrasi ke DB lokal
```

## Akun Demo Hasil Seed (`20261229033900_seed_cafepos_data`)
Password semua akun demo: `password123`
- **Admin**: `admin@cafesystem.com` (PIN: `1111`)
- **Cashier**: `cashier@cafesystem.com` (PIN: `2222`)
- **Waiter**: `waiter@cafesystem.com` (PIN: `3333`)
- **Kitchen / Barista**: `kitchen@cafesystem.com` (PIN: `4444`)

## Deployment ke Netlify
1. Hubungkan repositori ini ke project Netlify `cafepos-system` (atau deploy via `netlify deploy`).
2. Set environment variable rahasia di Netlify UI / CLI (`Functions` scope):
   ```bash
   netlify env:set JWT_SECRET "<random-64-char-secret>" --secret
   ```
3. Kehadiran `@netlify/database` di `package.json` akan memicu provisioning Netlify Database dan mengeksekusi migrasi di `netlify/database/migrations/` secara otomatis saat deploy.
