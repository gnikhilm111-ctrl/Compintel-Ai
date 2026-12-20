# CompIntel AI — Prisma Transaction Lifecycle Fix Report

## 1. Confirmed Root Cause

The production failure on `POST /api/intelligence/analyze`:

```text
Starting live competitor research for: "amul"

Invalid `prisma.researchSource.findUnique()` invocation:

Transaction API error: Transaction not found.
Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore.
```

was caused by `researchRepository.persistDiscoveredSources` ([researchRepository.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/repositories/researchRepository.js)) opening a Prisma interactive transaction (`prisma.$transaction(async (tx) => { ... })`) with Prisma's default **5,000 ms timeout** and then executing a sequential loop of **two separate database round-trips per discovered source** (`await tx.researchSource.findUnique(...)` followed by `await tx.researchSource.create(...)` or `await tx.researchSource.update(...)`).

When live research discovered up to 20 unique sources across 4 Tavily search queries (or up to 80 with maximum query/result bounds), `persistDiscoveredSources` performed up to **40 sequential database queries** inside one open interactive transaction. Over Render-to-Supabase WAN/pooler latency (port `6543`, `pgbouncer=true`), those sequential round-trips exceeded Prisma's 5,000 ms interactive transaction timeout. Prisma's Query Engine closed and evicted the transaction ID mid-loop, causing the subsequent `await tx.researchSource.findUnique(...)` call in the next loop iteration to fail with Prisma `P2028` (`Transaction API error: Transaction not found`).

The exact same N×2 sequential interactive `$transaction` loop anti-pattern also existed in `strategicRepository.saveStrategicArtifactsTx` ([strategicRepository.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/repositories/strategicRepository.js)), which executed 5 sequential loops of `findUnique` + `update`/`upsert` inside one interactive transaction.

---

## 2. Exact Affected Files

### Modified Source Files
- [server/src/db/prismaClient.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/db/prismaClient.js)
- [server/src/repositories/researchRepository.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/repositories/researchRepository.js)
- [server/src/repositories/eventRepository.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/repositories/eventRepository.js)
- [server/src/repositories/strategicRepository.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/repositories/strategicRepository.js)
- [server/src/services/liveResearchService.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/liveResearchService.js)

### Modified / Added Test Files
- [server/tests/helpers/mockPrisma.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/helpers/mockPrisma.js)
- [server/tests/prismaTransactionLifecycle.test.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/prismaTransactionLifecycle.test.js) *(new)*
- [server/tests/integration/postgresIntegration.test.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/integration/postgresIntegration.test.js)

---

## 3. Explanation of the Transaction Lifecycle Bug

### Execution Flow Trace (`POST /api/intelligence/analyze`)
1. [intelligence.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/routes/intelligence.js) (`POST /api/intelligence/analyze`) calls `intelligenceOrchestrator.analyze(req.body)`.
2. [intelligenceOrchestrator.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/agents/intelligenceOrchestrator.js) creates an `IntelligenceAnalysisRun` and invokes `researchAgent.execute(...)` (wrapped in `executeAgentTaskWithRetry` with a 20,000 ms timeout) concurrently with `retrieveIsolatedHindsightContext`.
3. [researchAgent.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/agents/researchAgent.js) invokes `liveResearchService.researchCompetitor(...)`.
4. [liveResearchService.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/liveResearchService.js) runs Tavily queries, `robots.txt` checks, and `safeFetchExternalUrl` page fetches completely before beginning database persistence, then calls `researchRepository.persistDiscoveredSources(...)`.
5. `researchRepository.persistDiscoveredSources` previously opened `prisma.$transaction(async (tx) => ...)` and ran sequential `tx.researchSource.findUnique()` + `create()`/`update()` calls inside the transaction for every discovered URL.
6. After all sources finished or timed out, `liveResearchService` ran Groq LLM extraction outside any DB transaction, then called `eventRepository.createOrUpgradeEventWithSourceTx(...)` per extracted event, followed by `syncEventWithHindsightObservability(...)` outside the transaction.
7. Finally, `intelligenceOrchestrator` called `strategicRepository.saveStrategicArtifactsTx(...)`, which again ran sequential `findUnique` + `update`/`upsert` loops inside a single interactive `$transaction`.

### Lifecycle Weaknesses Found
- **Long N×2 interactive transaction loops:** Both `persistDiscoveredSources` and `saveStrategicArtifactsTx` held an interactive `$transaction` open across dozens of sequential round-trips, risking Prisma's 5,000 ms interactive transaction expiration (`P2028`) under production WAN latency.
- **No root-vs-`tx` client distinction or lifecycle guard:** Repository methods always called `getPrismaClient().$transaction(...)` without checking `isTransactionClient(db)`, and raw Prisma `tx` objects had no JS-level post-close/expiration guard to prevent late async callbacks from hitting expired transactions.
- **Mock test blind spot:** `mockPrisma.$transaction` previously passed the root mock client straight to the callback (`fn(client)`), masking `tx.$transaction` misuse, missing 5,000 ms expiration checks, and hiding post-callback `tx` access.
- **Missing abort checks before DB writes:** `liveResearchService.js` did not call `checkAborted()` immediately prior to `persistDiscoveredSources`, inside the event persistence loop, or prior to `evaluateResearchRunEvents`.
- **Dropped `provenanceMetadata` in `persistDiscoveredSources`:** `create` and `update` payloads in `researchRepository.persistDiscoveredSources` omitted `provenanceMetadata` passed by `liveResearchService.js`.

---

## 4. Changes Implemented

1. **Transaction Lifecycle Guards & Client Helpers ([prismaClient.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/db/prismaClient.js)):**
   - Added `TransactionLifecycleError` (`code: 'TRANSACTION_CLOSED'`).
   - Added `isTransactionClient(client)` and `assertTransactionActive(client)` to distinguish a root `PrismaClient` from an active `tx` client.
   - Added `createGuardedTransactionClient(rawTx, { timeoutMs })`, wrapping `tx` in a lifecycle proxy that blocks `$transaction`/`$connect`/`$disconnect` and immediately rejects any query attempted after commit, rollback, or timeout expiration.
   - Added `runInTransaction(fn, { db, maxWait, timeout })` (reuses active `tx` without nesting `$transaction`, or starts a short-lived guarded interactive transaction on the root `PrismaClient`).
   - Added `runBatchTransaction(stepFactories, { db })` to execute writes via Prisma's non-interactive atomic batch `prisma.$transaction([...PrismaPromises])` on root `PrismaClient` (eliminating interactive Transaction IDs and 5,000 ms timeout expiration) while supporting sequential reuse on an active `tx` client and snapshot rollback on `mockPrisma`.
   - Updated `wrapDatabaseError` to translate `TransactionLifecycleError` and `P2028` cleanly without exposing raw Prisma internals.

2. **Batched, Short-Lived Source Persistence ([researchRepository.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/repositories/researchRepository.js)):**
   - Refactored `persistDiscoveredSources` to normalize and deduplicate incoming sources in memory first, perform one batched `findMany({ where: { competitorId, normalizedUrl: { in: normUrls } } })` outside any interactive transaction, skip writes entirely if no new or higher-evidence sources exist, and otherwise persist via a single atomic `runBatchTransaction` containing `createMany({ skipDuplicates: true })`, only upgraded `update` calls, and a canonical `findMany` read-back.
   - Preserved `provenanceMetadata` on both creation and evidence-rank upgrade (`full_page` > `snippet_only`).

3. **Guarded Event+Source Persistence ([eventRepository.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/repositories/eventRepository.js)):**
   - Updated `createOrUpgradeEventWithSourceTx` to accept optional `db` and run through `runInTransaction` with bounded `maxWait`/`timeout`.
   - Replaced `tx.researchSource.create` with `tx.researchSource.upsert` (`update: {}`) when creating a new source to prevent `P2002` transaction abort on concurrent requests.

4. **Batched Strategic Artifact Persistence ([strategicRepository.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/repositories/strategicRepository.js)):**
   - Refactored `saveStrategicArtifactsTx` to deduplicate all 5 strategic entity arrays in memory, pre-fetch existing rows with batched `findMany` queries (`Promise.all` on root `PrismaClient`, or sequentially when `isTransactionClient(target)` is true so concurrent queries never share one `tx` client), and atomically persist all `upsert` operations via `runBatchTransaction`.

5. **Abort Guardrails Before Persistence ([liveResearchService.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/liveResearchService.js)):**
   - Added `checkAborted()` immediately before `persistDiscoveredSources`, inside the validated-event indexing loop, and prior to `evaluateResearchRunEvents`. All Tavily, `robots.txt`, `safeFetchExternalUrl`, Groq, and Hindsight HTTP calls remain strictly outside all database transactions.

6. **High-Fidelity Mock & Regression Suite ([mockPrisma.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/helpers/mockPrisma.js), [prismaTransactionLifecycle.test.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/prismaTransactionLifecycle.test.js), [postgresIntegration.test.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/integration/postgresIntegration.test.js)):**
   - Updated `mockPrisma.$transaction` to enforce scoped `txClient` proxies without `$transaction`, simulate 5,000 ms timeout expiration throwing Prisma `P2028`, reject post-close `tx` usage, support batch `$transaction([...])` rollback, and support `researchSource.createMany` and `researchSource.upsert`.

---

## 5. Tests and Results

| Check | Command | Scope / Environment | Result |
| --- | --- | --- | --- |
| Transaction Lifecycle Regression Tests | `node --experimental-strip-types --test server/tests/prismaTransactionLifecycle.test.js` | Mocked Tavily/Groq HTTP + `mockPrisma` (8 tests: root-vs-`tx` isolation, expired `tx` rejection, Tavily/page/LLM outside DB tx on `POST /api/intelligence/analyze`, 25 sources under simulated 250 ms/query latency, duplicate & rank preservation, batch & interactive rollback, concurrent persistence, batch inside active `tx`) | **PASSED (8/8)** |
| Full Server Test Suite | `npm test --workspace=server` | All 16 server unit/API suites (`mockPrisma`, mocked external providers) | **PASSED (92/92)** |
| Prisma Schema Validation | `npm run db:validate --workspace=server` | Offline schema validation against `server/prisma/schema.prisma` | **PASSED** |
| Isolated PostgreSQL Integration Suite | `npm run test:pg --workspace=server` | Real PostgreSQL integration tests (`tests/integration/postgresIntegration.test.js`) | **SKIPPED (`TEST_DATABASE_URL` is not configured in `server/.env`)** |
| Frontend Production Build | `npm run build --workspace=client` | Vite 5.4.21 production bundle (`client/dist`) | **PASSED (`dist/index.html` 1.10 kB, CSS 36.96 kB, JS 345.50 kB)** |

---

## 6. Database Changes

- **None.** No Prisma schema changes (`server/prisma/schema.prisma`) and no SQL migrations were added or modified. All existing constraints (`@@unique([competitorId, normalizedUrl])`, `@@unique([competitorId, sourceId, normalizedTitle])`, foreign keys, cascades) remain intact.

---

## 7. Deployment Instructions

1. Ensure your Supabase/PostgreSQL runtime environment variable `DATABASE_URL` uses `?pgbouncer=true&sslmode=require` if using the Transaction Pooler (port `6543`), or Session Pooler (port `5432`) with `?sslmode=require`, and `DIRECT_URL` points to port `5432` for Prisma CLI commands.
2. Pull the updated backend code (`server/src/db/prismaClient.js`, `server/src/repositories/*.js`, `server/src/services/liveResearchService.js`).
3. Verify schema validity and regenerate Prisma Client during build:
   ```bash
   npm ci
   npm run db:validate --workspace=server
   npm run db:generate --workspace=server
   npm run build --workspace=client
   ```
4. Start the Express server (`npm start --workspace=server` or your Render start command) and run a smoke check against `GET /api/ready` and `POST /api/intelligence/analyze` for `"amul"`.

---

## 8. Remaining Risks

1. **Real PostgreSQL integration suite unexecuted here:** `npm run test:pg --workspace=server` was skipped because no isolated `TEST_DATABASE_URL` is configured locally (`server/.env` has only `DATABASE_URL` and `DIRECT_URL`, which must not be wiped by test table cleanups). Batch `persistDiscoveredSources` and `saveStrategicArtifactsTx` should be verified against an isolated PostgreSQL instance (`TEST_DATABASE_URL`) or staging Render+Supabase deploy before declaring live DB sign-off.
2. **In-process concurrency locks:** `activeResearchCompetitors` and `activeAnalysisCompetitors` are in-memory `Set`s scoped to a single Node.js process; horizontal multi-instance scaling still requires sticky sessions or a distributed lock.
3. **In-flight PostgreSQL query cancellation:** Once a PostgreSQL query inside `runInTransaction` or `runBatchTransaction` has been dispatched to the driver, `AbortSignal` prevents starting subsequent steps/queries, but cannot forcibly cancel the already-dispatched database round-trip at the socket level.
