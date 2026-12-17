-- Phase 4: Multi-Agent Intelligence Analysis Persistence
CREATE TABLE "IntelligenceAnalysisRun" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "researchRunId" TEXT,
    "objective" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'full',
    "forceFreshResearch" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'running',
    "provider" TEXT,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingEventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingSourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "finalReport" JSONB,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntelligenceAnalysisRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentExecutionRecord" (
    "id" TEXT NOT NULL,
    "analysisRunId" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "agentName" TEXT NOT NULL,
    "executionOrder" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "supportingEventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingSourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "evidenceReferences" JSONB,
    "structuredOutput" JSONB,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "AgentExecutionRecord_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "IntelligenceAnalysisRun_competitorId_startedAt_idx" ON "IntelligenceAnalysisRun"("competitorId", "startedAt" DESC);
CREATE INDEX "IntelligenceAnalysisRun_status_idx" ON "IntelligenceAnalysisRun"("status");
CREATE INDEX "AgentExecutionRecord_analysisRunId_executionOrder_idx" ON "AgentExecutionRecord"("analysisRunId", "executionOrder");
CREATE INDEX "AgentExecutionRecord_competitorId_agentName_idx" ON "AgentExecutionRecord"("competitorId", "agentName");

ALTER TABLE "IntelligenceAnalysisRun" ADD CONSTRAINT "IntelligenceAnalysisRun_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IntelligenceAnalysisRun" ADD CONSTRAINT "IntelligenceAnalysisRun_researchRunId_fkey" FOREIGN KEY ("researchRunId") REFERENCES "ResearchRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AgentExecutionRecord" ADD CONSTRAINT "AgentExecutionRecord_analysisRunId_fkey" FOREIGN KEY ("analysisRunId") REFERENCES "IntelligenceAnalysisRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
