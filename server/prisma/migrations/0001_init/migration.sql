-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Competitor" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "website" TEXT,
    "industry" TEXT NOT NULL DEFAULT 'General',
    "description" TEXT NOT NULL DEFAULT '',
    "tagline" TEXT,
    "strategicFocus" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "techStack" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "headquarters" TEXT,
    "employees" TEXT,
    "funding" TEXT,
    "founded" TEXT,
    "threatLevel" TEXT NOT NULL DEFAULT 'MEDIUM',
    "threatScore" INTEGER NOT NULL DEFAULT 50,
    "marketShare" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Competitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchRun" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "provider" TEXT,
    "topic" TEXT,
    "queriesExecuted" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "sourcesDiscovered" INTEGER NOT NULL DEFAULT 0,
    "unsafeSourcesRejected" INTEGER NOT NULL DEFAULT 0,
    "sourcesBlockedByRobots" INTEGER NOT NULL DEFAULT 0,
    "pagesAttempted" INTEGER NOT NULL DEFAULT 0,
    "pagesFetched" INTEGER NOT NULL DEFAULT 0,
    "pagesInaccessible" INTEGER NOT NULL DEFAULT 0,
    "eventsExtracted" INTEGER NOT NULL DEFAULT 0,
    "eventsRejected" INTEGER NOT NULL DEFAULT 0,
    "duplicatesSkipped" INTEGER NOT NULL DEFAULT 0,
    "newEventsIndexed" INTEGER NOT NULL DEFAULT 0,
    "diagnosticMetadata" JSONB,

    CONSTRAINT "ResearchRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchSource" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "researchRunId" TEXT,
    "url" TEXT NOT NULL,
    "normalizedUrl" TEXT NOT NULL,
    "title" TEXT,
    "publisherDomain" TEXT,
    "publicationDate" DATE,
    "accessStatus" TEXT NOT NULL,
    "evidenceQuality" TEXT NOT NULL,
    "robotsPolicyStatus" TEXT,
    "retrievedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "provenanceMetadata" JSONB,

    CONSTRAINT "ResearchSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetitiveEvent" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "sourceId" TEXT,
    "researchRunId" TEXT,
    "title" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'General',
    "eventDate" DATE,
    "publicationDate" DATE,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "impactScore" INTEGER,
    "evidenceQuality" TEXT,
    "extractionStatus" TEXT,
    "confidence" DOUBLE PRECISION,
    "evidenceExcerpt" TEXT,
    "strategicImplications" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hindsightMemoryId" TEXT,
    "hindsightSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompetitiveEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Competitor_slug_key" ON "Competitor"("slug");

-- CreateIndex
CREATE INDEX "Competitor_name_idx" ON "Competitor"("name");

-- CreateIndex
CREATE INDEX "Competitor_industry_idx" ON "Competitor"("industry");

-- CreateIndex
CREATE INDEX "ResearchRun_competitorId_startedAt_idx" ON "ResearchRun"("competitorId", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "ResearchSource_competitorId_retrievedAt_idx" ON "ResearchSource"("competitorId", "retrievedAt" DESC);

-- CreateIndex
CREATE INDEX "ResearchSource_researchRunId_idx" ON "ResearchSource"("researchRunId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchSource_competitorId_normalizedUrl_key" ON "ResearchSource"("competitorId", "normalizedUrl");

-- CreateIndex
CREATE INDEX "CompetitiveEvent_competitorId_detectedAt_idx" ON "CompetitiveEvent"("competitorId", "detectedAt" DESC);

-- CreateIndex
CREATE INDEX "CompetitiveEvent_category_idx" ON "CompetitiveEvent"("category");

-- CreateIndex
CREATE INDEX "CompetitiveEvent_sourceId_idx" ON "CompetitiveEvent"("sourceId");

-- CreateIndex
CREATE INDEX "CompetitiveEvent_researchRunId_idx" ON "CompetitiveEvent"("researchRunId");

-- CreateIndex
CREATE UNIQUE INDEX "CompetitiveEvent_competitorId_normalizedTitle_key" ON "CompetitiveEvent"("competitorId", "normalizedTitle");

-- AddForeignKey
ALTER TABLE "ResearchRun" ADD CONSTRAINT "ResearchRun_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchSource" ADD CONSTRAINT "ResearchSource_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchSource" ADD CONSTRAINT "ResearchSource_researchRunId_fkey" FOREIGN KEY ("researchRunId") REFERENCES "ResearchRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitiveEvent" ADD CONSTRAINT "CompetitiveEvent_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitiveEvent" ADD CONSTRAINT "CompetitiveEvent_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "ResearchSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitiveEvent" ADD CONSTRAINT "CompetitiveEvent_researchRunId_fkey" FOREIGN KEY ("researchRunId") REFERENCES "ResearchRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

