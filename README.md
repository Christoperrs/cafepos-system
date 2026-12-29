# CaféPOS Backend & Database (`cafepos-system`)

Backend API and PostgreSQL database schema for **CaféPOS**, built with **Netlify Functions** (`.mts`), **Netlify Database** (`@netlify/database`), and **Drizzle ORM**.

## Tech Stack
- **Runtime**: Netlify Functions (TypeScript ESM `.mts`)
- **Database**: Netlify Database (Managed PostgreSQL) + `drizzle-orm/netlify-db`
- **Validation & Security**: `zod`, `jose` (JWT HS256), `bcryptjs` (password & PIN hashing), DB-backed `sessions`, and `audit_logs`
- **Testing**: Vitest + `@netlify/database-dev` (in-memory PostgreSQL for integration tests)

## Project Structure
```text
cafepos-system/
├── db/
│   ├── schema.ts                          # 21 PostgreSQL tables + enums + indexes
│   └── index.ts                           # Singleton Drizzle client
├── netlify/
│   ├── database/migrations/
│   │   ├── 20261229033800_init_cafepos_schema/
│   │   └── 20261229033900_seed_cafepos_data/
│   └── functions/                         # Serverless REST API endpoints
├── server/
│   ├── auth.ts, env.ts, http.ts, money.ts
│   └── services/order-engine.ts           # Transactional POS engine
├── docs/ERD_AND_PROCESS_FLOWS.md          # Analysis, complete ERD, & extended flows
├── tests/api.integration.test.ts          # End-to-end integration tests
├── drizzle.config.ts
└── netlify.toml
```

## Running Locally
```bash
npm install
npm test                            # Run all integration tests against local PostgreSQL
npm run typecheck                   # TypeScript verification
netlify dev                         # Start local Netlify server + local DB
netlify database migrations apply   # Apply migrations to local DB
```

## Seeded Demo Accounts (`20261229033900_seed_cafepos_data`)
Password for all demo accounts: `password123`
- **Admin**: `admin@cafesystem.com` (PIN: `1111`)
- **Cashier**: `cashier@cafesystem.com` (PIN: `2222`)
- **Waiter**: `waiter@cafesystem.com` (PIN: `3333`)
- **Kitchen / Barista**: `kitchen@cafesystem.com` (PIN: `4444`)

## Deploying to Netlify
1. Connect this repository to the `cafepos-system` Netlify project (or deploy via `netlify deploy`).
2. Set the secret environment variable in Netlify UI / CLI (`Functions` scope):
   ```bash
   netlify env:set JWT_SECRET "<random-64-char-secret>" --secret
   ```
3. Having `@netlify/database` in `package.json` automatically triggers Netlify Database provisioning and runs migrations in `netlify/database/migrations/` on deploy.
