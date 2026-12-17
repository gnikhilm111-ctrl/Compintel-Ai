-- Phase 5: Advanced Strategic Intelligence & Continuous Early Warning Models

CREATE TABLE "CompetitorMovement" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "analysisRunId" TEXT,
    "normalizedKey" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "previousState" TEXT,
    "newState" TEXT NOT NULL,
    "firstDetectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "occurrenceDate" DATE,
    "isNewlyDiscoveredOnly" BOOLEAN NOT NULL DEFAULT false,
    "supportingEventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingSourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "evidenceQuality" TEXT,
    "strategicSignificance" TEXT,
    "whyItMatters" TEXT NOT NULL,
    "priorityScore" DOUBLE PRECISION,
    "priorityBreakdown" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompetitorMovement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ThreatAssessment" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "analysisRunId" TEXT,
    "title" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "affectedTarget" TEXT,
    "category" TEXT NOT NULL DEFAULT 'General',
    "signalClassification" TEXT NOT NULL DEFAULT 'observed_threat',
    "likelihood" TEXT NOT NULL DEFAULT 'Medium',
    "potentialImpact" TEXT NOT NULL DEFAULT 'Medium',
    "urgency" TEXT NOT NULL DEFAULT 'Medium',
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "confidenceLabel" TEXT,
    "evidenceQuality" TEXT,
    "explanation" TEXT NOT NULL,
    "monitoringActions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "responseOptions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingEventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingSourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priorityScore" DOUBLE PRECISION,
    "priorityBreakdown" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ThreatAssessment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OpportunityAssessment" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "analysisRunId" TEXT,
    "title" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'General',
    "classification" TEXT NOT NULL DEFAULT 'hypothesis',
    "targetSegment" TEXT,
    "potentialValue" TEXT,
    "feasibility" TEXT NOT NULL DEFAULT 'Medium',
    "evidenceQuality" TEXT,
    "assumptions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "nextSteps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingEventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingSourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priorityScore" DOUBLE PRECISION,
    "priorityBreakdown" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OpportunityAssessment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PredictiveSignal" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "analysisRunId" TEXT,
    "title" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "signalStrength" TEXT NOT NULL DEFAULT 'Early signal',
    "observedPattern" TEXT NOT NULL,
    "futureImplication" TEXT NOT NULL,
    "timeHorizon" TEXT,
    "confidenceLevel" TEXT NOT NULL DEFAULT 'Low',
    "alternativeExplanations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "assumptions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "monitoringActions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingEventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingSourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PredictiveSignal_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StrategicRecommendationRecord" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "analysisRunId" TEXT,
    "title" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'Competitive differentiation',
    "businessObjective" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "expectedBenefit" TEXT,
    "potentialRisks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "complexity" TEXT NOT NULL DEFAULT 'Medium',
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "nextSteps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "assumptions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "successIndicators" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "relatedThreatTitles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "relatedOpportunityTitles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingEventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingSourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priorityScore" DOUBLE PRECISION,
    "priorityBreakdown" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StrategicRecommendationRecord_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StrategicGapAnalysis" (
    "id" TEXT NOT NULL,
    "subjectCompetitorId" TEXT NOT NULL,
    "comparedCompetitorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "analysisRunId" TEXT,
    "dimensions" JSONB NOT NULL,
    "comparativeStrengths" JSONB NOT NULL,
    "comparativeWeaknesses" JSONB NOT NULL,
    "differentiationAreas" JSONB NOT NULL,
    "competitiveGaps" JSONB NOT NULL,
    "researchGaps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "improvementOpportunities" JSONB NOT NULL,
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StrategicGapAnalysis_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "IntelligenceAlert" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "researchRunId" TEXT,
    "eventId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'General',
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "priorityScore" DOUBLE PRECISION,
    "status" TEXT NOT NULL DEFAULT 'new',
    "supportingEventIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supportingSourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "statusNote" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntelligenceAlert_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CompetitorMovement_competitorId_category_normalizedKey_key" ON "CompetitorMovement"("competitorId", "category", "normalizedKey");
CREATE INDEX "CompetitorMovement_competitorId_firstDetectedAt_idx" ON "CompetitorMovement"("competitorId", "firstDetectedAt" DESC);

CREATE UNIQUE INDEX "ThreatAssessment_competitorId_normalizedTitle_key" ON "ThreatAssessment"("competitorId", "normalizedTitle");
CREATE INDEX "ThreatAssessment_competitorId_priorityScore_idx" ON "ThreatAssessment"("competitorId", "priorityScore" DESC);

CREATE UNIQUE INDEX "OpportunityAssessment_competitorId_normalizedTitle_key" ON "OpportunityAssessment"("competitorId", "normalizedTitle");
CREATE INDEX "OpportunityAssessment_competitorId_priorityScore_idx" ON "OpportunityAssessment"("competitorId", "priorityScore" DESC);

CREATE UNIQUE INDEX "PredictiveSignal_competitorId_normalizedTitle_key" ON "PredictiveSignal"("competitorId", "normalizedTitle");
CREATE INDEX "PredictiveSignal_competitorId_createdAt_idx" ON "PredictiveSignal"("competitorId", "createdAt" DESC);

CREATE UNIQUE INDEX "StrategicRecommendationRecord_competitorId_normalizedTitle_key" ON "StrategicRecommendationRecord"("competitorId", "normalizedTitle");
CREATE INDEX "StrategicRecommendationRecord_competitorId_priorityScore_idx" ON "StrategicRecommendationRecord"("competitorId", "priorityScore" DESC);

CREATE INDEX "StrategicGapAnalysis_subjectCompetitorId_createdAt_idx" ON "StrategicGapAnalysis"("subjectCompetitorId", "createdAt" DESC);

CREATE UNIQUE INDEX "IntelligenceAlert_competitorId_dedupeKey_key" ON "IntelligenceAlert"("competitorId", "dedupeKey");
CREATE INDEX "IntelligenceAlert_competitorId_status_createdAt_idx" ON "IntelligenceAlert"("competitorId", "status", "createdAt" DESC);
CREATE INDEX "IntelligenceAlert_status_createdAt_idx" ON "IntelligenceAlert"("status", "createdAt" DESC);

ALTER TABLE "CompetitorMovement" ADD CONSTRAINT "CompetitorMovement_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ThreatAssessment" ADD CONSTRAINT "ThreatAssessment_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OpportunityAssessment" ADD CONSTRAINT "OpportunityAssessment_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PredictiveSignal" ADD CONSTRAINT "PredictiveSignal_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StrategicRecommendationRecord" ADD CONSTRAINT "StrategicRecommendationRecord_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StrategicGapAnalysis" ADD CONSTRAINT "StrategicGapAnalysis_subjectCompetitorId_fkey" FOREIGN KEY ("subjectCompetitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IntelligenceAlert" ADD CONSTRAINT "IntelligenceAlert_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
