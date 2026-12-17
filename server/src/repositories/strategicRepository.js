/**
 * CompIntel AI - Strategic Intelligence & Early Warning Repository (Phase 5)
 * Canonical PostgreSQL persistence for movements, threats, opportunities,
 * predictive signals, recommendations, gap analyses, and alerts.
 */

import { getPrismaClient, wrapDatabaseError } from '../db/prismaClient.js';
import { isValidIsoDate } from '../utils/validation.js';

function normalizeKey(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 140);
}

function mergeIdUnion(existingIds = [], incomingIds = []) {
  return Array.from(new Set([...(Array.isArray(existingIds) ? existingIds : []), ...(Array.isArray(incomingIds) ? incomingIds : [])].filter(Boolean)));
}

function toDateOnlyOrNull(isoStr) {
  if (!isoStr || !isValidIsoDate(String(isoStr))) return null;
  return new Date(`${String(isoStr).trim()}T00:00:00.000Z`);
}

export const ALLOWED_ALERT_STATUSES = ['new', 'acknowledged', 'dismissed', 'resolved'];

/**
 * Performs race-safe upsert for Phase 5 strategic entities inside an open Prisma transaction:
 * uses existing record to merge supportingEventIds/supportingSourceIds when already present,
 * and falls back to Prisma atomic `upsert` when creating so concurrent transactions never fail with P2002.
 */
async function upsertStrategicRecordTx(txDelegate, whereUnique, createData, buildUpdateData) {
  const existing = await txDelegate.findUnique({ where: whereUnique });
  if (existing) {
    return txDelegate.update({
      where: { id: existing.id },
      data: buildUpdateData(existing)
    });
  }

  return txDelegate.upsert({
    where: whereUnique,
    create: createData,
    update: buildUpdateData(createData)
  });
}

export const strategicRepository = {
  async saveStrategicArtifactsTx({
    competitorId,
    analysisRunId,
    movements = [],
    threats = [],
    opportunities = [],
    predictiveSignals = [],
    recommendations = []
  }) {
    try {
      const prisma = getPrismaClient();

      return await prisma.$transaction(async (tx) => {
        const savedMovements = [];
        for (const m of movements) {
          const normKey = normalizeKey(m.newState || m.description || m.category);
          if (!normKey) continue;
          const cat = m.category || 'General';
          savedMovements.push(await upsertStrategicRecordTx(
            tx.competitorMovement,
            {
              competitorId_category_normalizedKey: {
                competitorId,
                category: cat,
                normalizedKey: normKey
              }
            },
            {
              competitorId,
              analysisRunId,
              normalizedKey: normKey,
              category: cat,
              description: m.description,
              previousState: m.previousState || null,
              newState: m.newState || m.description,
              occurrenceDate: toDateOnlyOrNull(m.occurrenceDate),
              isNewlyDiscoveredOnly: Boolean(m.isNewlyDiscoveredOnly),
              supportingEventIds: mergeIdUnion([], m.supportingEventIds),
              supportingSourceIds: mergeIdUnion([], m.supportingSourceIds),
              evidenceQuality: m.evidenceQuality || null,
              strategicSignificance: m.strategicSignificance || null,
              whyItMatters: m.whyItMatters || m.description,
              priorityScore: typeof m.priorityScore === 'number' ? m.priorityScore : null,
              priorityBreakdown: m.priorityBreakdown ?? null
            },
            (existing) => ({
              analysisRunId,
              supportingEventIds: mergeIdUnion(existing.supportingEventIds, m.supportingEventIds),
              supportingSourceIds: mergeIdUnion(existing.supportingSourceIds, m.supportingSourceIds),
              previousState: m.previousState ?? existing.previousState,
              evidenceQuality: m.evidenceQuality || existing.evidenceQuality,
              strategicSignificance: m.strategicSignificance || existing.strategicSignificance,
              whyItMatters: m.whyItMatters || existing.whyItMatters,
              priorityScore: m.priorityScore ?? existing.priorityScore,
              priorityBreakdown: m.priorityBreakdown ?? existing.priorityBreakdown
            })
          ));
        }

        const savedThreats = [];
        for (const t of threats) {
          const normTitle = normalizeKey(t.title);
          if (!normTitle) continue;
          savedThreats.push(await upsertStrategicRecordTx(
            tx.threatAssessment,
            { competitorId_normalizedTitle: { competitorId, normalizedTitle: normTitle } },
            {
              competitorId,
              analysisRunId,
              title: t.title,
              normalizedTitle: normTitle,
              description: t.rationale || t.description || t.title,
              affectedTarget: t.affectedTarget || competitorId,
              category: t.category || 'General',
              signalClassification: t.signalClassification || 'observed_threat',
              likelihood: t.likelihood || 'Medium',
              potentialImpact: t.potentialImpact || 'Medium',
              urgency: t.urgency || 'Medium',
              severity: t.severity || 'MEDIUM',
              confidenceLabel: t.confidenceLabel || null,
              evidenceQuality: t.evidenceQuality || null,
              explanation: t.explanation || t.rationale || t.title,
              monitoringActions: Array.isArray(t.monitoringActions) ? t.monitoringActions : [],
              responseOptions: Array.isArray(t.responseOptions) ? t.responseOptions : [],
              supportingEventIds: mergeIdUnion([], t.supportingEventIds),
              supportingSourceIds: mergeIdUnion([], t.supportingSourceIds),
              priorityScore: typeof t.priorityScore === 'number' ? t.priorityScore : null,
              priorityBreakdown: t.priorityBreakdown ?? null
            },
            (existing) => ({
              analysisRunId,
              description: t.rationale || t.description || existing.description,
              signalClassification: t.signalClassification || existing.signalClassification,
              likelihood: t.likelihood || existing.likelihood,
              potentialImpact: t.potentialImpact || existing.potentialImpact,
              urgency: t.urgency || existing.urgency,
              severity: t.severity || existing.severity,
              confidenceLabel: t.confidenceLabel || existing.confidenceLabel,
              evidenceQuality: t.evidenceQuality || existing.evidenceQuality,
              explanation: t.explanation || t.rationale || existing.explanation,
              monitoringActions: t.monitoringActions?.length ? t.monitoringActions : existing.monitoringActions,
              responseOptions: t.responseOptions?.length ? t.responseOptions : existing.responseOptions,
              supportingEventIds: mergeIdUnion(existing.supportingEventIds, t.supportingEventIds),
              supportingSourceIds: mergeIdUnion(existing.supportingSourceIds, t.supportingSourceIds),
              priorityScore: t.priorityScore ?? existing.priorityScore,
              priorityBreakdown: t.priorityBreakdown ?? existing.priorityBreakdown
            })
          ));
        }

        const savedOpportunities = [];
        for (const o of opportunities) {
          const normTitle = normalizeKey(o.title);
          if (!normTitle) continue;
          savedOpportunities.push(await upsertStrategicRecordTx(
            tx.opportunityAssessment,
            { competitorId_normalizedTitle: { competitorId, normalizedTitle: normTitle } },
            {
              competitorId,
              analysisRunId,
              title: o.title,
              normalizedTitle: normTitle,
              description: o.rationale || o.description || o.title,
              category: o.category || 'Market gap',
              classification: o.classification || 'hypothesis',
              targetSegment: o.targetSegment || null,
              potentialValue: o.potentialValue || null,
              feasibility: o.feasibility || 'Medium',
              evidenceQuality: o.evidenceQuality || null,
              assumptions: Array.isArray(o.assumptions) ? o.assumptions : [],
              limitations: Array.isArray(o.limitations) ? o.limitations : [],
              nextSteps: Array.isArray(o.nextSteps) ? o.nextSteps : [],
              supportingEventIds: mergeIdUnion([], o.supportingEventIds),
              supportingSourceIds: mergeIdUnion([], o.supportingSourceIds),
              priorityScore: typeof o.priorityScore === 'number' ? o.priorityScore : null,
              priorityBreakdown: o.priorityBreakdown ?? null
            },
            (existing) => ({
              analysisRunId,
              description: o.rationale || o.description || existing.description,
              classification: o.classification || existing.classification,
              targetSegment: o.targetSegment || existing.targetSegment,
              potentialValue: o.potentialValue || existing.potentialValue,
              feasibility: o.feasibility || existing.feasibility,
              evidenceQuality: o.evidenceQuality || existing.evidenceQuality,
              assumptions: o.assumptions?.length ? o.assumptions : existing.assumptions,
              limitations: o.limitations?.length ? o.limitations : existing.limitations,
              nextSteps: o.nextSteps?.length ? o.nextSteps : existing.nextSteps,
              supportingEventIds: mergeIdUnion(existing.supportingEventIds, o.supportingEventIds),
              supportingSourceIds: mergeIdUnion(existing.supportingSourceIds, o.supportingSourceIds),
              priorityScore: o.priorityScore ?? existing.priorityScore,
              priorityBreakdown: o.priorityBreakdown ?? existing.priorityBreakdown
            })
          ));
        }

        const savedSignals = [];
        for (const s of predictiveSignals) {
          const normTitle = normalizeKey(s.title || s.observedPattern);
          if (!normTitle) continue;
          savedSignals.push(await upsertStrategicRecordTx(
            tx.predictiveSignal,
            { competitorId_normalizedTitle: { competitorId, normalizedTitle: normTitle } },
            {
              competitorId,
              analysisRunId,
              title: s.title || s.observedPattern,
              normalizedTitle: normTitle,
              description: s.description,
              signalStrength: s.signalStrength || 'Early signal',
              observedPattern: s.observedPattern,
              futureImplication: s.futureImplication,
              timeHorizon: s.timeHorizon || null,
              confidenceLevel: s.confidenceLevel || 'Low',
              alternativeExplanations: Array.isArray(s.alternativeExplanations) ? s.alternativeExplanations : [],
              assumptions: Array.isArray(s.assumptions) ? s.assumptions : [],
              monitoringActions: Array.isArray(s.monitoringActions) ? s.monitoringActions : [],
              supportingEventIds: mergeIdUnion([], s.supportingEventIds),
              supportingSourceIds: mergeIdUnion([], s.supportingSourceIds)
            },
            (existing) => ({
              analysisRunId,
              description: s.description || existing.description,
              signalStrength: s.signalStrength || existing.signalStrength,
              observedPattern: s.observedPattern || existing.observedPattern,
              futureImplication: s.futureImplication || existing.futureImplication,
              timeHorizon: s.timeHorizon ?? existing.timeHorizon,
              confidenceLevel: s.confidenceLevel || existing.confidenceLevel,
              alternativeExplanations: s.alternativeExplanations?.length ? s.alternativeExplanations : existing.alternativeExplanations,
              assumptions: s.assumptions?.length ? s.assumptions : existing.assumptions,
              monitoringActions: s.monitoringActions?.length ? s.monitoringActions : existing.monitoringActions,
              supportingEventIds: mergeIdUnion(existing.supportingEventIds, s.supportingEventIds),
              supportingSourceIds: mergeIdUnion(existing.supportingSourceIds, s.supportingSourceIds)
            })
          ));
        }

        const savedRecs = [];
        for (const r of recommendations) {
          const normTitle = normalizeKey(r.title);
          if (!normTitle) continue;
          savedRecs.push(await upsertStrategicRecordTx(
            tx.strategicRecommendationRecord,
            { competitorId_normalizedTitle: { competitorId, normalizedTitle: normTitle } },
            {
              competitorId,
              analysisRunId,
              title: r.title,
              normalizedTitle: normTitle,
              category: r.category || 'Competitive differentiation',
              businessObjective: r.businessObjective || r.relevance || r.rationale || r.title,
              description: r.action || r.description || r.rationale,
              expectedBenefit: r.expectedBenefit || null,
              potentialRisks: Array.isArray(r.potentialRisks) ? r.potentialRisks : [],
              complexity: r.complexity || 'Medium',
              priority: r.priority || 'MEDIUM',
              nextSteps: Array.isArray(r.nextSteps) ? r.nextSteps : [],
              assumptions: Array.isArray(r.assumptions) ? r.assumptions : [],
              limitations: Array.isArray(r.limitations) ? r.limitations : [],
              successIndicators: Array.isArray(r.successIndicators) ? r.successIndicators : [],
              relatedThreatTitles: Array.isArray(r.relatedThreatTitles) ? r.relatedThreatTitles : [],
              relatedOpportunityTitles: Array.isArray(r.relatedOpportunityTitles) ? r.relatedOpportunityTitles : [],
              supportingEventIds: mergeIdUnion([], r.supportingEventIds),
              supportingSourceIds: mergeIdUnion([], r.supportingSourceIds),
              priorityScore: typeof r.priorityScore === 'number' ? r.priorityScore : null,
              priorityBreakdown: r.priorityBreakdown ?? null
            },
            (existing) => ({
              analysisRunId,
              category: r.category || existing.category,
              businessObjective: r.businessObjective || existing.businessObjective,
              description: r.action || r.description || existing.description,
              expectedBenefit: r.expectedBenefit || existing.expectedBenefit,
              potentialRisks: r.potentialRisks?.length ? r.potentialRisks : existing.potentialRisks,
              complexity: r.complexity || existing.complexity,
              priority: r.priority || existing.priority,
              nextSteps: r.nextSteps?.length ? r.nextSteps : existing.nextSteps,
              assumptions: r.assumptions?.length ? r.assumptions : existing.assumptions,
              limitations: r.limitations?.length ? r.limitations : existing.limitations,
              successIndicators: r.successIndicators?.length ? r.successIndicators : existing.successIndicators,
              relatedThreatTitles: r.relatedThreatTitles?.length ? r.relatedThreatTitles : existing.relatedThreatTitles,
              relatedOpportunityTitles: r.relatedOpportunityTitles?.length ? r.relatedOpportunityTitles : existing.relatedOpportunityTitles,
              supportingEventIds: mergeIdUnion(existing.supportingEventIds, r.supportingEventIds),
              supportingSourceIds: mergeIdUnion(existing.supportingSourceIds, r.supportingSourceIds),
              priorityScore: r.priorityScore ?? existing.priorityScore,
              priorityBreakdown: r.priorityBreakdown ?? existing.priorityBreakdown
            })
          ));
        }

        return {
          movements: savedMovements,
          threats: savedThreats,
          opportunities: savedOpportunities,
          predictiveSignals: savedSignals,
          recommendations: savedRecs
        };
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to persist strategic intelligence artifacts.');
    }
  },

  async saveGapAnalysis(gapData) {
    try {
      const prisma = getPrismaClient();
      return await prisma.strategicGapAnalysis.create({
        data: {
          subjectCompetitorId: gapData.subjectCompetitorId,
          comparedCompetitorIds: Array.isArray(gapData.comparedCompetitorIds) ? gapData.comparedCompetitorIds : [],
          analysisRunId: gapData.analysisRunId || null,
          dimensions: gapData.dimensions || [],
          comparativeStrengths: gapData.comparativeStrengths || [],
          comparativeWeaknesses: gapData.comparativeWeaknesses || [],
          differentiationAreas: gapData.differentiationAreas || [],
          competitiveGaps: gapData.competitiveGaps || [],
          researchGaps: Array.isArray(gapData.researchGaps) ? gapData.researchGaps : [],
          improvementOpportunities: gapData.improvementOpportunities || [],
          limitations: Array.isArray(gapData.limitations) ? gapData.limitations : []
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to save strategic gap analysis.');
    }
  },

  async upsertAlertIfNew(alertData) {
    try {
      const prisma = getPrismaClient();
      const whereKey = {
        competitorId_dedupeKey: {
          competitorId: alertData.competitorId,
          dedupeKey: alertData.dedupeKey
        }
      };

      const existing = await prisma.intelligenceAlert.findUnique({ where: whereKey });
      if (existing) {
        return { created: false, alert: existing };
      }

      try {
        const created = await prisma.intelligenceAlert.create({
          data: {
            competitorId: alertData.competitorId,
            researchRunId: alertData.researchRunId || null,
            eventId: alertData.eventId || null,
            dedupeKey: alertData.dedupeKey,
            title: alertData.title,
            description: alertData.description,
            category: alertData.category || 'General',
            severity: alertData.severity || 'MEDIUM',
            priorityScore: typeof alertData.priorityScore === 'number' ? alertData.priorityScore : null,
            status: 'new',
            supportingEventIds: mergeIdUnion([], alertData.supportingEventIds),
            supportingSourceIds: mergeIdUnion([], alertData.supportingSourceIds)
          }
        });
        return { created: true, alert: created };
      } catch (createErr) {
        // Handle concurrent duplicate alert race (P2002 unique constraint on [competitorId, dedupeKey])
        if (createErr?.code === 'P2002') {
          const winner = await prisma.intelligenceAlert.findUnique({ where: whereKey });
          if (winner) {
            return { created: false, alert: winner };
          }
        }
        throw createErr;
      }
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to persist intelligence alert.');
    }
  },

  async listCompetitorStrategicOverview(competitorId, limit = 25) {
    try {
      const prisma = getPrismaClient();
      const [movements, threats, opportunities, predictiveSignals, recommendations, gapAnalyses, alerts] = await Promise.all([
        prisma.competitorMovement.findMany({ where: { competitorId }, orderBy: { firstDetectedAt: 'desc' }, take: limit }),
        prisma.threatAssessment.findMany({ where: { competitorId }, orderBy: [{ priorityScore: 'desc' }, { updatedAt: 'desc' }], take: limit }),
        prisma.opportunityAssessment.findMany({ where: { competitorId }, orderBy: [{ priorityScore: 'desc' }, { updatedAt: 'desc' }], take: limit }),
        prisma.predictiveSignal.findMany({ where: { competitorId }, orderBy: { createdAt: 'desc' }, take: limit }),
        prisma.strategicRecommendationRecord.findMany({ where: { competitorId }, orderBy: [{ priorityScore: 'desc' }, { updatedAt: 'desc' }], take: limit }),
        prisma.strategicGapAnalysis.findMany({ where: { subjectCompetitorId: competitorId }, orderBy: { createdAt: 'desc' }, take: 5 }),
        prisma.intelligenceAlert.findMany({ where: { competitorId }, orderBy: { createdAt: 'desc' }, take: limit })
      ]);

      return {
        movements,
        threats,
        opportunities,
        predictiveSignals,
        recommendations,
        gapAnalyses,
        alerts
      };
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to query competitor strategic intelligence.');
    }
  },

  async getGlobalDashboardOverview({ limit = 8 } = {}) {
    try {
      const prisma = getPrismaClient();
      const [
        competitors,
        recentMovements,
        topThreats,
        topOpportunities,
        recentAnalyses,
        recentResearchRuns
      ] = await Promise.all([
        prisma.competitor.findMany({ select: { id: true, slug: true, name: true } }),
        prisma.competitorMovement.findMany({ orderBy: { firstDetectedAt: 'desc' }, take: limit }),
        prisma.threatAssessment.findMany({ orderBy: [{ priorityScore: 'desc' }, { updatedAt: 'desc' }], take: limit }),
        prisma.opportunityAssessment.findMany({ orderBy: [{ priorityScore: 'desc' }, { updatedAt: 'desc' }], take: limit }),
        prisma.intelligenceAnalysisRun.findMany({ orderBy: { startedAt: 'desc' }, take: limit }),
        prisma.researchRun.findMany({ orderBy: { startedAt: 'desc' }, take: limit })
      ]);

      const [
        alerts,
        totalSources,
        fullPageCount,
        manualCount,
        snippetOnlyCount,
        unverifiedCount
      ] = await Promise.all([
        prisma.intelligenceAlert.findMany({ orderBy: { createdAt: 'desc' }, take: 12 }),
        prisma.researchSource.count(),
        prisma.competitiveEvent.count({ where: { evidenceQuality: 'full_page' } }),
        prisma.competitiveEvent.count({ where: { evidenceQuality: 'manual' } }),
        prisma.competitiveEvent.count({ where: { evidenceQuality: 'snippet_only' } }),
        prisma.competitiveEvent.count({ where: { OR: [{ evidenceQuality: null }, { evidenceQuality: 'unverified' }] } })
      ]);

      const compNameById = new Map(competitors.map((c) => [c.id, c.name]));
      const attachComp = (row) => ({
        ...row,
        competitorName: compNameById.get(row.competitorId) || row.competitorId
      });

      return {
        recentMovements: recentMovements.map(attachComp),
        topThreats: topThreats.map(attachComp),
        topOpportunities: topOpportunities.map(attachComp),
        recentAnalyses: recentAnalyses.map((r) => ({
          id: r.id,
          competitorId: r.competitorId,
          competitorName: compNameById.get(r.competitorId) || r.competitorId,
          objective: r.objective,
          scope: r.scope,
          status: r.status,
          startedAt: r.startedAt,
          completedAt: r.completedAt,
          warnings: r.warnings || []
        })),
        recentResearchRuns: recentResearchRuns.map(attachComp),
        highPriorityAlerts: alerts.map(attachComp),
        openAlertsCount: alerts.filter((a) => a.status === 'new').length,
        evidenceCoverage: {
          totalSources,
          totalEvents: fullPageCount + manualCount + snippetOnlyCount + unverifiedCount,
          fullPage: fullPageCount,
          manual: manualCount,
          snippetOnly: snippetOnlyCount,
          unverified: unverifiedCount
        }
      };
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to build global intelligence dashboard overview.');
    }
  },

  async listAlerts({ competitorId = null, status = null, limit = 50 } = {}) {
    try {
      const prisma = getPrismaClient();
      const where = {};
      if (competitorId) where.competitorId = competitorId;
      if (status) where.status = status;
      return await prisma.intelligenceAlert.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: Math.min(Number(limit) || 50, 200),
        include: {
          competitor: { select: { id: true, slug: true, name: true } }
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to list intelligence alerts.');
    }
  },

  async updateAlertStatus(alertId, nextStatus, statusNote = null) {
    if (!ALLOWED_ALERT_STATUSES.includes(nextStatus)) {
      const err = new Error(`Invalid alert status '${nextStatus}'. Allowed: ${ALLOWED_ALERT_STATUSES.join(', ')}.`);
      err.statusCode = 400;
      throw err;
    }

    try {
      const prisma = getPrismaClient();
      const existing = await prisma.intelligenceAlert.findUnique({ where: { id: alertId } });
      if (!existing) return null;

      const now = new Date();
      return await prisma.intelligenceAlert.update({
        where: { id: alertId },
        data: {
          status: nextStatus,
          ...(statusNote !== null ? { statusNote: String(statusNote).slice(0, 500) } : {}),
          ...(nextStatus === 'acknowledged' ? { acknowledgedAt: now } : {}),
          ...(nextStatus === 'dismissed' ? { dismissedAt: now } : {}),
          ...(nextStatus === 'resolved' ? { resolvedAt: now } : {})
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to update alert status.');
    }
  }
};
