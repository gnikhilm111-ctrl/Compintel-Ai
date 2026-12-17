# CompIntel AI — Database Deployment & Operations Guide

## 1. Architecture Summary

- **Canonical Store:** PostgreSQL managed via Prisma (`@prisma/client` / `prisma` `6.19.3`).
- **Schema:** [server/prisma/schema.prisma](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/prisma/schema.prisma)
- **Migrations (ordered, sequential):**
  1. [0001_init/migration.sql](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/prisma/migrations/0001_init/migration.sql): `Competitor`, `ResearchRun`, `ResearchSource`, `CompetitiveEvent`.
  2. [0002_dedupe_and_hindsight_sync/migration.sql](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/prisma/migrations/0002_dedupe_and_hindsight_sync/migration.sql): Relaxes `CompetitiveEvent` title uniqueness to `(competitorId, sourceId, normalizedTitle)` and adds Hindsight sync observability columns (`hindsightSyncStatus`, `hindsightSyncError`, `hindsightSyncAttempts`, `hindsightLastAttemptAt`).
  3. [0003_multi_agent_intelligence/migration.sql](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/prisma/migrations/0003_multi_agent_intelligence/migration.sql): `IntelligenceAnalysisRun`, `AgentExecutionRecord`.
  4. [0004_strategic_intelligence/migration.sql](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/prisma/migrations/0004_strategic_intelligence/migration.sql): `CompetitorMovement`, `ThreatAssessment`, `OpportunityAssessment`, `PredictiveSignal`, `StrategicRecommendationRecord`, `StrategicGapAnalysis`, `IntelligenceAlert`.

> **Important Failure Policy:** CompIntel AI does **not** fall back to fake/in-memory competitor data in production if PostgreSQL is down or unconfigured. Endpoints cleanly raise HTTP `503 DatabaseUnavailableError` via [prismaClient.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/db/prismaClient.js).

---

## 2. Schema Integrity, Constraints & Concurrency Guarantees

- **Referential Integrity & Cascades:** All child entities (`ResearchRun`, `ResearchSource`, `CompetitiveEvent`, `IntelligenceAnalysisRun`, strategic assessments, and `IntelligenceAlert`) foreign-key to `Competitor.id` with `ON DELETE CASCADE`, while optional source/run links use `ON DELETE SET NULL`.
- **Nullable Unique Deduplication Note:** `CompetitiveEvent` enforces `@@unique([competitorId, sourceId, normalizedTitle])`. In PostgreSQL, `NULL` `sourceId` values are distinct in standard B-tree unique indexes, so source-less manual events are additionally checked in [eventRepository.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/repositories/eventRepository.js) by `(competitorId, sourceId=null, normalizedTitle, eventDate, description)` before inserting.
- **Transactional Atomicity:**
  - `eventRepository.createOrUpgradeEventWithSourceTx`: atomically creates/upgrades `ResearchSource` + `CompetitiveEvent` inside `prisma.$transaction`, never downgrading stronger `full_page` evidence with `snippet_only`.
  - `strategicRepository.saveStrategicArtifactsTx`: saves movements, threats, opportunities, predictive signals, and recommendations in one transaction.
  - `strategicRepository.upsertAlertIfNew`: handles concurrent `[competitorId, dedupeKey]` unique `P2002` collisions idempotently without failing research/analysis pipelines.
- **Connection Variables & Supabase PostgreSQL:**
  - `DATABASE_URL`: Primary runtime connection string used by Express / `PrismaClient`. For Supabase, use the **Session Pooler (port `5432`, IPv4-compatible)** with TLS:
    ```text
    postgresql://postgres.<PROJECT_REF>:<URL_ENCODED_PASSWORD>@aws-0-<REGION>.pooler.supabase.com:5432/postgres?sslmode=require
    ```
    *(If switching runtime traffic to Supabase's Transaction Pooler on port `6543` later, append `?pgbouncer=true&sslmode=require` to `DATABASE_URL` so Prisma disables prepared statements in transaction pooling mode.)*
  - `DIRECT_URL`: Direct or Session-mode PostgreSQL connection (`directUrl = env("DIRECT_URL")` in [schema.prisma](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/prisma/schema.prisma)) used automatically by Prisma CLI (`prisma migrate deploy`, `prisma migrate dev`) for schema locks and migrations. Use the Supabase **Session Pooler or direct PostgreSQL connection on port `5432`**:
    ```text
    postgresql://postgres.<PROJECT_REF>:<URL_ENCODED_PASSWORD>@aws-0-<REGION>.pooler.supabase.com:5432/postgres?sslmode=require
    ```
  - `TEST_DATABASE_URL`: Separate isolated PostgreSQL test database used exclusively by `npm run test:pg --workspace=server`. Must differ from `DATABASE_URL` and `DIRECT_URL` so destructive test cleanups never touch development or production data.
- **Connection Pooling:** Append Prisma pool parameters (`&connection_limit=10&pool_timeout=15`) if tuning pool sizing on managed environments.
- **Graceful Disconnection:** `server.js` registers `SIGINT` and `SIGTERM` handlers calling `disconnectDatabase()` before process exit.

---

## 3. Controlled Production Migration Workflow

Never run `prisma migrate dev` or destructive resets in production. Always validate and deploy committed SQL migrations with `prisma migrate deploy`:

```bash
# 1. Validate schema integrity (safe, offline)
npm run db:validate --workspace=server

# 2. Generate Prisma Client for the target runtime architecture
npm run db:generate --workspace=server

# 3. Inspect migration status against target DATABASE_URL
npx --workspace=server prisma migrate status --schema=prisma/schema.prisma

# 4. Apply pending migrations safely in production
npm run db:deploy --workspace=server
```

*(Never run `npm run db:seed --workspace=server` in production unless you explicitly want clearly tagged `isDemo: true` sample competitor records.)*

---

## 4. Isolated PostgreSQL Verification (Staging / Pre-Release)

1. Point `TEST_DATABASE_URL` to a dedicated isolated test database (never your development or production DB).
2. Apply migrations cleanly to the test DB, then run `npm run test:pg --workspace=server`:

```powershell
# PowerShell example (replace YOUR_PASSWORD with your real local/test password)
$env:DATABASE_URL="postgresql://postgres:YOUR_PASSWORD@127.0.0.1:5432/compintel_ai_test?schema=public"
npm run db:deploy --workspace=server
$env:TEST_DATABASE_URL=$env:DATABASE_URL
$env:DATABASE_URL="postgresql://postgres:YOUR_PASSWORD@127.0.0.1:5432/compintel_ai?schema=public"
npm run test:pg --workspace=server
```

---

## 5. Backup, Restore & Rollback Procedures

### Pre-Migration Backup (Logical Custom-Format Dump)
Run before any schema migration or major release:
```bash
pg_dump --format=custom --no-owner --no-privileges --dbname="$DATABASE_URL" --file="compintel_backup_$(date -u +%Y%m%dT%H%M%SZ).dump"
```

### Verification Restore into Isolated Staging Database
```bash
createdb compintel_restore_verify
pg_restore --no-owner --no-privileges --dbname="postgresql://USER:PASS@HOST:5432/compintel_restore_verify" compintel_backup_TIMESTAMP.dump
```

### Rollback Guidance
- Prisma does not auto-generate down migrations; if a migration must be reversed, **restore the pre-migration `pg_dump` snapshot** or apply a tested forward-fix SQL migration recorded in `prisma/migrations/`.
- Maintain point-in-time recovery (PITR) WAL archiving on managed PostgreSQL (RDS / Cloud SQL / Neon / Supabase / Render Postgres) with at least 7 days retention.
