-- Phase 3.1: Refine event deduplication & add Hindsight sync observability
-- 1. Drop overly restrictive (competitorId, normalizedTitle) uniqueness that blocked
--    legitimate distinct events sharing similar/identical titles across different dates or sources.
DROP INDEX IF EXISTS "CompetitiveEvent_competitorId_normalizedTitle_key";

-- 2. Add Hindsight synchronization status and retry tracking columns
ALTER TABLE "CompetitiveEvent"
  ADD COLUMN IF NOT EXISTS "hindsightSyncStatus" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS "hindsightSyncError" TEXT,
  ADD COLUMN IF NOT EXISTS "hindsightSyncAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "hindsightLastAttemptAt" TIMESTAMP(3);

-- 3. Scope unique title deduplication to source provenance (competitorId, sourceId, normalizedTitle)
--    and keep an index on (competitorId, normalizedTitle) plus sync status for reconciliation queries.
CREATE INDEX IF NOT EXISTS "CompetitiveEvent_competitorId_normalizedTitle_idx" ON "CompetitiveEvent"("competitorId", "normalizedTitle");
CREATE INDEX IF NOT EXISTS "CompetitiveEvent_hindsightSyncStatus_idx" ON "CompetitiveEvent"("hindsightSyncStatus");
CREATE UNIQUE INDEX IF NOT EXISTS "CompetitiveEvent_competitorId_sourceId_normalizedTitle_key" ON "CompetitiveEvent"("competitorId", "sourceId", "normalizedTitle");
