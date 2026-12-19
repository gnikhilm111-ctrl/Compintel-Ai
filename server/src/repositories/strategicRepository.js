/**
 * CompIntel AI - Strategic Intelligence & Early Warning Repository (Phase 5)
 * Canonical PostgreSQL persistence for movements, threats, opportunities,
 * predictive signals, recommendations, gap analyses, and alerts.
 */

import {
  getPrismaClient,
  isTransactionClient,
  assertTransactionActive,
  runBatchTransaction,
  wrapDatabaseError
} from '../db/prismaClient.js';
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

function dedupeItemsByKey(items, getKey) {
  const byKey = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const key = getKey(item);
    if (!key) continue;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        ...item,
        supportingEventIds: mergeIdUnion([], item.supportingEventIds),
        supportingSourceIds: mergeIdUnion([], item.supportingSourceIds)
      });
    } else {
      byKey.set(key, {
        ...prev,
        ...item,
        supportingEventIds: mergeIdUnion(prev.supportingEventIds, item.supportingEventIds),
        supportingSourceIds: mergeIdUnion(prev.supportingSourceIds, item.supportingSourceIds)
      });
    }
  }
  return Array.from(byKey.entries());
}

const strategicWriteQueues = new Map();

async function withCompetitorStrategicWriteLock(competitorId, fn) {
  const prev = strategicWriteQueues.get(competitorId) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tail = prev.then(() => gate, () => gate);
  strategicWriteQueues.set(competitorId, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (strategicWriteQueues.get(competitorId) === tail) {
      strategicWriteQueues.delete(competitorId);
    }
  }
}

function hasAllIds(actualIds = [], requiredIds = []) {
  if (!Array.isArray(requiredIds) || requiredIds.length === 0) return true;
  const set = new Set(Array.isArray(actualIds) ? actualIds : []);
  return requiredIds.every((id) => set.has(id));
}

export const strategicRepository = {
  async saveStrategicArtifactsTx({
    competitorId,
    analysisRunId,
    movements = [],
    threats = [],
    opportunities = [],
    predictiveSignals = [],
    recommendations = [],
    db = null
  }) {
    try {
      const target = db || getPrismaClient();
      assertTransactionActive(target);

      const dedupedMovements = dedupeItemsByKey(movements, (m) => {
        const normKey = normalizeKey(m.newState || m.description || m.category);
        if (!normKey) return null;
        return `${m.category || 'General'}::${normKey}`;
      });
      const dedupedThreats = dedupeItemsByKey(threats, (t) => normalizeKey(t.title));
      const dedupedOpportunities = dedupeItemsByKey(opportunities, (o) => normalizeKey(o.title));
      const dedupedSignals = dedupeItemsByKey(predictiveSignals, (s) => normalizeKey(s.title || s.observedPattern));
      const dedupedRecs = dedupeItemsByKey(recommendations, (r) => normalizeKey(r.title));

      if (
        dedupedMovements.length === 0 &&
        dedupedThreats.length === 0 &&
        dedupedOpportunities.length === 0 &&
        dedupedSignals.length === 0 &&
        dedupedRecs.length === 0
      ) {
        return {
          movements: [],
          threats: [],
          opportunities: [],
          predictiveSignals: [],
          recommendations: []
        };
      }

      const movementKeys = Array.from(new Set(dedupedMovements.map(([, m]) => normalizeKey(m.newState || m.description || m.category))));
      const threatKeys = dedupedThreats.map(([k]) => k);
      const oppKeys = dedupedOpportunities.map(([k]) => k);
      const signalKeys = dedupedSignals.map(([k]) => k);
      const recKeys = dedupedRecs.map(([k]) => k);

      const fetchExistingMovements = (client) => movementKeys.length
        ? client.competitorMovement.findMany({ where: { competitorId, normalizedKey: { in: movementKeys } } })
        : Promise.resolve([]);
      const fetchExistingThreats = (client) => threatKeys.length
        ? client.threatAssessment.findMany({ where: { competitorId, normalizedTitle: { in: threatKeys } } })
        : Promise.resolve([]);
      const fetchExistingOpps = (client) => oppKeys.length
        ? client.opportunityAssessment.findMany({ where: { competitorId, normalizedTitle: { in: oppKeys } } })
        : Promise.resolve([]);
      const fetchExistingSignals = (client) => signalKeys.length
        ? client.predictiveSignal.findMany({ where: { competitorId, normalizedTitle: { in: signalKeys } } })
        : Promise.resolve([]);
      const fetchExistingRecs = (client) => recKeys.length
        ? client.strategicRecommendationRecord.findMany({ where: { competitorId, normalizedTitle: { in: recKeys } } })
        : Promise.resolve([]);

      const executeStrategicPass = async () => {
        const maxAttempts = isTransactionClient(target) ? 1 : 2;
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          let existingMovements;
          let existingThreats;
          let existingOpps;
          let existingSignals;
          let existingRecs;

          // Never run concurrent Promise.all queries sharing a single interactive transaction client
          if (isTransactionClient(target)) {
            existingMovements = await fetchExistingMovements(target);
            existingThreats = await fetchExistingThreats(target);
            existingOpps = await fetchExistingOpps(target);
            existingSignals = await fetchExistingSignals(target);
            existingRecs = await fetchExistingRecs(target);
          } else {
            [existingMovements, existingThreats, existingOpps, existingSignals, existingRecs] = await Promise.all([
              fetchExistingMovements(target),
              fetchExistingThreats(target),
              fetchExistingOpps(target),
              fetchExistingSignals(target),
              fetchExistingRecs(target)
            ]);
          }

          const existingMovementMap = new Map(existingMovements.map((r) => [`${r.category}::${r.normalizedKey}`, r]));
          const existingThreatMap = new Map(existingThreats.map((r) => [r.normalizedTitle, r]));
          const existingOppMap = new Map(existingOpps.map((r) => [r.normalizedTitle, r]));
          const existingSignalMap = new Map(existingSignals.map((r) => [r.normalizedTitle, r]));
          const existingRecMap = new Map(existingRecs.map((r) => [r.normalizedTitle, r]));

          const stepFactories = [];

          const buildModelSteps = (dedupedEntries, existingMap, delegateName, fetchFn, buildPayloads) => {
            if (dedupedEntries.length === 0) return;
            const toCreate = [];
            const toUpdate = [];
            for (const [key, item] of dedupedEntries) {
              const existing = existingMap.get(key);
              const { createData, updateData } = buildPayloads(key, item, existing, attempt > 1);
              if (!existing) {
                toCreate.push(createData);
              } else {
                toUpdate.push({ id: existing.id, updatedAt: existing.updatedAt, updateData });
              }
            }
            if (toCreate.length > 0) {
              stepFactories.push((client) => client[delegateName].createMany({ data: toCreate, skipDuplicates: true }));
            }
            for (const u of toUpdate) {
              stepFactories.push((client) => client[delegateName].update({
                where: { id: u.id, updatedAt: u.updatedAt },
                data: u.updateData
              }));
            }
            stepFactories.push((client) => fetchFn(client));
          };

          buildModelSteps(
            dedupedMovements,
            existingMovementMap,
            'competitorMovement',
            fetchExistingMovements,
            (_key, m, existing, isConcurrentReconcile) => {
              const cat = m.category || 'General';
              const normKey = normalizeKey(m.newState || m.description || m.category);
              const createData = {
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
                ...(m.priorityBreakdown != null ? { priorityBreakdown: m.priorityBreakdown } : {})
              };
              const base = existing || createData;
              const updateData = isConcurrentReconcile
                ? {
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, m.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, m.supportingSourceIds),
                    previousState: base.previousState ?? m.previousState ?? null
                  }
                : {
                    analysisRunId,
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, m.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, m.supportingSourceIds),
                    previousState: m.previousState ?? base.previousState,
                    evidenceQuality: m.evidenceQuality || base.evidenceQuality,
                    strategicSignificance: m.strategicSignificance || base.strategicSignificance,
                    whyItMatters: m.whyItMatters || base.whyItMatters,
                    priorityScore: m.priorityScore ?? base.priorityScore,
                    ...(m.priorityBreakdown !== undefined ? { priorityBreakdown: m.priorityBreakdown ?? base.priorityBreakdown } : {})
                  };
              return { createData, updateData };
            }
          );

          buildModelSteps(
            dedupedThreats,
            existingThreatMap,
            'threatAssessment',
            fetchExistingThreats,
            (normTitle, t, existing, isConcurrentReconcile) => {
              const createData = {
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
                ...(t.priorityBreakdown != null ? { priorityBreakdown: t.priorityBreakdown } : {})
              };
              const base = existing || createData;
              const updateData = isConcurrentReconcile
                ? {
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, t.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, t.supportingSourceIds)
                  }
                : {
                    analysisRunId,
                    description: t.rationale || t.description || base.description,
                    signalClassification: t.signalClassification || base.signalClassification,
                    likelihood: t.likelihood || base.likelihood,
                    potentialImpact: t.potentialImpact || base.potentialImpact,
                    urgency: t.urgency || base.urgency,
                    severity: t.severity || base.severity,
                    confidenceLabel: t.confidenceLabel || base.confidenceLabel,
                    evidenceQuality: t.evidenceQuality || base.evidenceQuality,
                    explanation: t.explanation || t.rationale || base.explanation,
                    monitoringActions: t.monitoringActions?.length ? t.monitoringActions : base.monitoringActions,
                    responseOptions: t.responseOptions?.length ? t.responseOptions : base.responseOptions,
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, t.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, t.supportingSourceIds),
                    priorityScore: t.priorityScore ?? base.priorityScore,
                    ...(t.priorityBreakdown !== undefined ? { priorityBreakdown: t.priorityBreakdown ?? base.priorityBreakdown } : {})
                  };
              return { createData, updateData };
            }
          );

          buildModelSteps(
            dedupedOpportunities,
            existingOppMap,
            'opportunityAssessment',
            fetchExistingOpps,
            (normTitle, o, existing, isConcurrentReconcile) => {
              const createData = {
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
                ...(o.priorityBreakdown != null ? { priorityBreakdown: o.priorityBreakdown } : {})
              };
              const base = existing || createData;
              const updateData = isConcurrentReconcile
                ? {
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, o.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, o.supportingSourceIds)
                  }
                : {
                    analysisRunId,
                    description: o.rationale || o.description || base.description,
                    classification: o.classification || base.classification,
                    targetSegment: o.targetSegment || base.targetSegment,
                    potentialValue: o.potentialValue || base.potentialValue,
                    feasibility: o.feasibility || base.feasibility,
                    evidenceQuality: o.evidenceQuality || base.evidenceQuality,
                    assumptions: o.assumptions?.length ? o.assumptions : base.assumptions,
                    limitations: o.limitations?.length ? o.limitations : base.limitations,
                    nextSteps: o.nextSteps?.length ? o.nextSteps : base.nextSteps,
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, o.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, o.supportingSourceIds),
                    priorityScore: o.priorityScore ?? base.priorityScore,
                    ...(o.priorityBreakdown !== undefined ? { priorityBreakdown: o.priorityBreakdown ?? base.priorityBreakdown } : {})
                  };
              return { createData, updateData };
            }
          );

          buildModelSteps(
            dedupedSignals,
            existingSignalMap,
            'predictiveSignal',
            fetchExistingSignals,
            (normTitle, s, existing, isConcurrentReconcile) => {
              const createData = {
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
              };
              const base = existing || createData;
              const updateData = isConcurrentReconcile
                ? {
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, s.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, s.supportingSourceIds)
                  }
                : {
                    analysisRunId,
                    description: s.description || base.description,
                    signalStrength: s.signalStrength || base.signalStrength,
                    observedPattern: s.observedPattern || base.observedPattern,
                    futureImplication: s.futureImplication || base.futureImplication,
                    timeHorizon: s.timeHorizon ?? base.timeHorizon,
                    confidenceLevel: s.confidenceLevel || base.confidenceLevel,
                    alternativeExplanations: s.alternativeExplanations?.length ? s.alternativeExplanations : base.alternativeExplanations,
                    assumptions: s.assumptions?.length ? s.assumptions : base.assumptions,
                    monitoringActions: s.monitoringActions?.length ? s.monitoringActions : base.monitoringActions,
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, s.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, s.supportingSourceIds)
                  };
              return { createData, updateData };
            }
          );

          buildModelSteps(
            dedupedRecs,
            existingRecMap,
            'strategicRecommendationRecord',
            fetchExistingRecs,
            (normTitle, r, existing, isConcurrentReconcile) => {
              const createData = {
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
                ...(r.priorityBreakdown != null ? { priorityBreakdown: r.priorityBreakdown } : {})
              };
              const base = existing || createData;
              const updateData = isConcurrentReconcile
                ? {
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, r.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, r.supportingSourceIds)
                  }
                : {
                    analysisRunId,
                    category: r.category || base.category,
                    businessObjective: r.businessObjective || base.businessObjective,
                    description: r.action || r.description || base.description,
                    expectedBenefit: r.expectedBenefit || base.expectedBenefit,
                    potentialRisks: r.potentialRisks?.length ? r.potentialRisks : base.potentialRisks,
                    complexity: r.complexity || base.complexity,
                    priority: r.priority || base.priority,
                    nextSteps: r.nextSteps?.length ? r.nextSteps : base.nextSteps,
                    assumptions: r.assumptions?.length ? r.assumptions : base.assumptions,
                    limitations: r.limitations?.length ? r.limitations : base.limitations,
                    successIndicators: r.successIndicators?.length ? r.successIndicators : base.successIndicators,
                    relatedThreatTitles: r.relatedThreatTitles?.length ? r.relatedThreatTitles : base.relatedThreatTitles,
                    relatedOpportunityTitles: r.relatedOpportunityTitles?.length ? r.relatedOpportunityTitles : base.relatedOpportunityTitles,
                    supportingEventIds: mergeIdUnion(base.supportingEventIds, r.supportingEventIds),
                    supportingSourceIds: mergeIdUnion(base.supportingSourceIds, r.supportingSourceIds),
                    priorityScore: r.priorityScore ?? base.priorityScore,
                    ...(r.priorityBreakdown !== undefined ? { priorityBreakdown: r.priorityBreakdown ?? base.priorityBreakdown } : {})
                  };
              return { createData, updateData };
            }
          );

          try {
            const batchResults = await runBatchTransaction(stepFactories, { db: target });

            // Extract the trailing findMany result for each non-empty model group
            let cursor = 0;
            const takeModelRows = (dedupedEntries, existingMap) => {
              if (dedupedEntries.length === 0) return [];
              let hasCreate = false;
              let updateCount = 0;
              for (const [k] of dedupedEntries) {
                if (existingMap.has(k)) updateCount += 1;
                else hasCreate = true;
              }
              cursor += (hasCreate ? 1 : 0) + updateCount;
              const rows = batchResults[cursor];
              cursor += 1;
              return Array.isArray(rows) ? rows : [];
            };

            const savedMovements = takeModelRows(dedupedMovements, existingMovementMap);
            const savedThreats = takeModelRows(dedupedThreats, existingThreatMap);
            const savedOpportunities = takeModelRows(dedupedOpportunities, existingOppMap);
            const savedSignals = takeModelRows(dedupedSignals, existingSignalMap);
            const savedRecs = takeModelRows(dedupedRecs, existingRecMap);

            // Detect concurrent skipDuplicates collision where a concurrent writer created the key
            // before our createMany ran, leaving our incoming supportingEventIds/SourceIds unmerged.
            const checkNeedsMerge = (dedupedEntries, savedRows, keyFn) => {
              const byKey = new Map(savedRows.map((r) => [keyFn(r), r]));
              return dedupedEntries.some(([k, item]) => {
                const row = byKey.get(k);
                return !row || !hasAllIds(row.supportingEventIds, item.supportingEventIds) || !hasAllIds(row.supportingSourceIds, item.supportingSourceIds);
              });
            };

            const needsConcurrentMerge =
              attempt < maxAttempts &&
              (
                checkNeedsMerge(dedupedMovements, savedMovements, (r) => `${r.category}::${r.normalizedKey}`) ||
                checkNeedsMerge(dedupedThreats, savedThreats, (r) => r.normalizedTitle) ||
                checkNeedsMerge(dedupedOpportunities, savedOpportunities, (r) => r.normalizedTitle) ||
                checkNeedsMerge(dedupedSignals, savedSignals, (r) => r.normalizedTitle) ||
                checkNeedsMerge(dedupedRecs, savedRecs, (r) => r.normalizedTitle)
              );

            if (needsConcurrentMerge) {
              continue;
            }

            return {
              movements: savedMovements,
              threats: savedThreats,
              opportunities: savedOpportunities,
              predictiveSignals: savedSignals,
              recommendations: savedRecs
            };
          } catch (batchErr) {
            if (batchErr?.code === 'P2025' && attempt < maxAttempts) {
              // Optimistic concurrency conflict (updatedAt changed concurrently); retry once with merged state
              continue;
            }
            throw batchErr;
          }
        }
      };

      if (isTransactionClient(target)) {
        return await executeStrategicPass();
      }
      return await withCompetitorStrategicWriteLock(competitorId, executeStrategicPass);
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
