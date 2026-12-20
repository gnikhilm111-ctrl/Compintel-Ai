/**
 * CompIntel AI - Intelligence Orchestrator Agent (Phase 4 + Phase 5 Strategic Intelligence)
 *
 * Central coordinator executing:
 *   1. IntelligenceAnalysisRequest validation
 *   2. Competitor profile & persisted history retrieval
 *   3. Concurrent ResearchAgent + competitor-isolated Hindsight lookup
 *   4. EvidenceAnalystAgent -> MarketIntelligenceAgent -> StrategyAgent
 *   5. Transparent Intelligence Prioritization scoring & Strategic Gap Analysis
 *   6. Durable persistence of IntelligenceAnalysisRun + Phase 5 strategic models + early-warning alerts
 */

import { competitorService } from '../services/competitorService.js';
import { eventRepository } from '../repositories/eventRepository.js';
import { researchRepository } from '../repositories/researchRepository.js';
import { analysisRepository } from '../repositories/analysisRepository.js';
import { strategicRepository } from '../repositories/strategicRepository.js';
import { hindsightMemoryService, isHindsightConfigured } from '../services/hindsightMemoryService.js';
import {
  buildPrioritizedIntelligenceFeed,
  scoreIntelligenceFinding
} from '../services/intelligencePrioritizationService.js';
import { alertEngineService } from '../services/alertEngineService.js';
import { strategicGapAnalysisService } from '../services/strategicGapAnalysisService.js';
import { sharedGroqRateLimitCoordinator } from '../services/groqRateLimitCoordinator.js';
import { assessFindingDateProvenance } from '../utils/validation.js';
import { logger } from '../utils/logger.js';
import {
  validateIntelligenceAnalysisRequest,
  validateIntelligenceReport
} from './schemas.js';
import { researchAgent } from './researchAgent.js';
import { evidenceAnalystAgent } from './evidenceAnalystAgent.js';
import { marketIntelligenceAgent } from './marketIntelligenceAgent.js';
import { multiAgentStrategyAgent } from './strategyAgentCoordinator.js';

async function retrieveIsolatedHindsightContext(competitor, objective, hindsightService = hindsightMemoryService) {
  if (!isHindsightConfigured()) {
    return { status: 'unconfigured', memories: [], warning: null };
  }

  try {
    const raw = await hindsightService.queryMemory({
      competitorId: competitor.id,
      query: objective,
      limit: 10
    });
    const list = Array.isArray(raw) ? raw : [];
    const isolated = list.filter((m) => {
      if (!m || !m.competitorId) return false;
      const mId = String(m.competitorId).trim().toLowerCase();
      return mId === competitor.id.toLowerCase() || (competitor.slug && mId === competitor.slug.toLowerCase());
    });
    return { status: 'connected', memories: isolated, warning: null };
  } catch (err) {
    logger.warn('[IntelligenceOrchestrator] Hindsight context retrieval failed; continuing cleanly.', {
      competitorId: competitor.id,
      error: err?.message
    });
    return {
      status: 'unavailable',
      memories: [],
      warning: 'Hindsight contextual memory unavailable; analysis grounded strictly in PostgreSQL records.'
    };
  }
}

function getBestRatingForEventIds(eventIds = [], assessmentById) {
  const rank = { Strong: 5, Moderate: 4, Weak: 3, Conflicting: 2, Unverified: 1 };
  let best = null;
  for (const id of eventIds) {
    const a = assessmentById.get(id);
    if (!a) continue;
    if (!best || (rank[a.rating] || 0) > (rank[best.rating] || 0)) {
      best = a;
    }
  }
  return best;
}

const activeAnalysisCompetitors = new Set();

function parseBoundedBudgetMs(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

export const intelligenceOrchestrator = {
  async analyze(rawRequest = {}, options = {}) {
    const validIds = await competitorService.getValidCompetitorIds();
    const reqCheck = validateIntelligenceAnalysisRequest(rawRequest, validIds);
    if (!reqCheck.valid) {
      const unknownComp = reqCheck.errors.some((e) => e.includes('Unknown competitorId'));
      const err = new Error(reqCheck.errors.join(' '));
      err.statusCode = unknownComp ? 404 : 400;
      throw err;
    }

    const {
      competitorId,
      analysisObjective,
      analysisScope,
      forceFreshResearch,
      researchTopic,
      comparedCompetitorIds
    } = reqCheck.data;

    const competitor = await competitorService.getCompetitorById(competitorId);
    if (!competitor) {
      const notFound = new Error(`Competitor '${competitorId}' not found.`);
      notFound.statusCode = 404;
      throw notFound;
    }

    if (activeAnalysisCompetitors.has(competitor.id)) {
      return {
        analysisRunId: null,
        status: 'already_running',
        agentStatuses: {},
        report: null,
        agentExecutions: [],
        warnings: [`An intelligence analysis for ${competitor.name} is already running. Please wait for it to finish.`],
        limitations: ['Concurrent analysis skipped to prevent duplicate strategic synthesis runs.']
      };
    }

    activeAnalysisCompetitors.add(competitor.id);
    let runRecord = null;
    const warnings = [];
    const limitations = [];
    let researchRunId = null;

    try {
      runRecord = await analysisRepository.createAnalysisRun({
        competitorId: competitor.id,
        objective: analysisObjective,
        scope: analysisScope,
        forceFreshResearch
      });

    const agents = {
      research: options.researchAgent || researchAgent,
      evidence: options.evidenceAnalystAgent || evidenceAnalystAgent,
      market: options.marketIntelligenceAgent || marketIntelligenceAgent,
      strategy: options.strategyAgent || multiAgentStrategyAgent
    };

    const agentExecutions = [];

    const persistExec = async (order, result) => {
      const persistedOutput = result.output
        ? (result.providerDiagnostics
            ? { ...result.output, providerDiagnostics: result.providerDiagnostics }
            : result.output)
        : (result.providerDiagnostics
            ? { providerDiagnostics: result.providerDiagnostics }
            : null);

      const saved = await analysisRepository.recordAgentExecution({
        analysisRunId: runRecord.id,
        competitorId: competitor.id,
        agentName: result.agentName,
        executionOrder: order,
        status: result.status,
        attemptCount: result.attemptCount,
        durationMs: result.durationMs,
        supportingEventIds: result.supportingEventIds,
        supportingSourceIds: result.supportingSourceIds,
        evidenceReferences: result.evidenceReferences,
        structuredOutput: persistedOutput,
        warnings: result.warnings,
        limitations: result.limitations,
        error: result.error
      });
      agentExecutions.push(result);
      if (Array.isArray(result.warnings)) warnings.push(...result.warnings);
      if (Array.isArray(result.limitations)) limitations.push(...result.limitations);
      return saved;
    };

      const [existingEvents, recentRuns] = await Promise.all([
        eventRepository.getByCompetitor(competitor.id),
        researchRepository.listRunsByCompetitor(competitor.id, 5)
      ]);

      const rateLimitCoordinator = options.rateLimitCoordinator || sharedGroqRateLimitCoordinator;
      const researchTimeoutMs = options.researchTimeoutMs ?? parseBoundedBudgetMs(process.env.RESEARCH_AGENT_TIMEOUT_MS, 60_000, 5_000, 120_000);
      const agentTimeoutMs = options.agentTimeoutMs ?? parseBoundedBudgetMs(process.env.AGENT_TASK_TIMEOUT_MS, 45_000, 3_000, 90_000);
      const agentMaxRetries = options.agentMaxRetries ?? parseBoundedBudgetMs(process.env.AGENT_MAX_RETRIES, 2, 0, 4);

      const [researchResult, hindsightRes] = await Promise.all([
        agents.research.execute({
          competitor,
          existingEvents,
          recentResearchRuns: recentRuns,
          analysisRunId: runRecord.id,
          analysisScope,
          forceFreshResearch,
          researchTopic,
          provider: options.provider || null,
          fetchFn: options.fetchFn,
          robotsPolicy: options.robotsPolicy || null,
          llmFn: options.researchLlmFn || options.llmFn || null,
          rateLimitCoordinator,
          timeoutMs: researchTimeoutMs,
          maxRetries: options.researchMaxRetries ?? 0
        }),
        retrieveIsolatedHindsightContext(competitor, analysisObjective, options.hindsightService)
      ]);

      if (researchResult.researchRunId) researchRunId = researchResult.researchRunId;
      await persistExec(1, researchResult);

      if (hindsightRes.warning) warnings.push(hindsightRes.warning);

      const findings = researchResult.output?.findings || [];
      const findingsById = new Map(findings.map((f) => [f.eventId, f]));

      const evidenceResult = await agents.evidence.execute({
        competitor,
        findings,
        analysisObjective,
        analysisRunId: runRecord.id,
        llmFn: options.evidenceLlmFn || options.llmFn || null,
        rateLimitCoordinator,
        timeoutMs: agentTimeoutMs,
        maxRetries: agentMaxRetries
      });
      await persistExec(2, evidenceResult);

      const validatedEvidence = evidenceResult.output || null;

      let marketResult;
      let strategyResult;

      if (analysisScope === 'evidence_only') {
        const skippedBase = {
          status: 'skipped',
          competitorId: competitor.id,
          analysisRunId: runRecord.id,
          durationMs: 0,
          attemptCount: 1,
          supportingEventIds: [],
          supportingSourceIds: [],
          evidenceReferences: [],
          limitations: ['Skipped due to analysisScope=evidence_only.'],
          warnings: [],
          error: null,
          output: null
        };
        marketResult = { ...skippedBase, agentName: 'MarketIntelligenceAgent' };
        strategyResult = { ...skippedBase, agentName: 'StrategyAgent' };
        await persistExec(3, marketResult);
        await persistExec(4, strategyResult);
      } else {
        marketResult = await agents.market.execute({
          competitor,
          findings,
          evidenceAssessment: validatedEvidence,
          hindsightContext: hindsightRes.memories,
          analysisObjective,
          analysisRunId: runRecord.id,
          llmFn: options.marketLlmFn || options.llmFn || null,
          rateLimitCoordinator,
          timeoutMs: agentTimeoutMs,
          maxRetries: agentMaxRetries
        });
        await persistExec(3, marketResult);

        strategyResult = await agents.strategy.execute({
          competitor,
          findings,
          evidenceAssessment: validatedEvidence,
          marketIntelligence: marketResult.output || null,
          analysisObjective,
          analysisRunId: runRecord.id,
          llmFn: options.strategyLlmFn || options.llmFn || null,
          rateLimitCoordinator,
          timeoutMs: agentTimeoutMs,
          maxRetries: agentMaxRetries
        });
        await persistExec(4, strategyResult);
      }

      const activeFailures = agentExecutions.filter((a) => a.status === 'failed' || a.status === 'timed_out');
      const anySuccess = agentExecutions.some((a) => a.status === 'completed' || a.status === 'partial' || a.status === 'reused');
      const overallStatus = activeFailures.length === 0
        ? (agentExecutions.some((a) => a.status === 'partial') ? 'partial' : 'completed')
        : (anySuccess ? 'partial' : 'failed');

      const assessmentById = new Map(
        (validatedEvidence?.assessments || []).map((a) => [a.eventId, a])
      );

      const dateAuditById = new Map();
      const verifiedObservations = findings.map((f) => {
        const assessed = assessmentById.get(f.eventId);
        const dateAudit = assessFindingDateProvenance(f);
        dateAuditById.set(f.eventId, dateAudit);
        const mergedUnsupportedClaims = Array.from(new Set([
          ...(assessed?.unsupportedClaims || []),
          ...(dateAudit.hasDateDiscrepancy && dateAudit.discrepancyReason ? [dateAudit.discrepancyReason] : [])
        ]));
        return {
          eventId: f.eventId,
          sourceId: f.sourceId,
          sourceUrl: f.sourceUrl,
          title: f.title,
          category: f.category,
          description: f.description,
          eventDate: dateAudit.effectiveEventDate,
          publicationDate: f.publicationDate,
          dateType: dateAudit.effectiveDateType,
          dateNote: dateAudit.discrepancyReason || null,
          referencedHistoricalYears: dateAudit.referencedHistoricalYears,
          evidenceQuality: f.evidenceQuality,
          evidenceRating: assessed?.rating || (f.sourceUrl ? 'Weak' : 'Unverified'),
          ratingRationale: assessed?.ratingRationale || null,
          unsupportedClaims: mergedUnsupportedClaims
        };
      });

      const marketOut = marketResult.output || {
        trends: [],
        movements: [],
        opportunities: [],
        threats: [],
        predictiveSignals: [],
        strategicFocusShifts: []
      };
      const strategyOut = strategyResult.output || {
        strengths: [],
        weaknesses: [],
        recommendations: [],
        assumptions: []
      };

      // Transparent Phase 5 scoring across movements, threats, opportunities, recommendations
      const scoreItem = (item, impactLabel, urgencyLabel, category, text) => {
        const refEvent = findingsById.get(item.supportingEventIds?.[0]);
        const refAudit = refEvent ? dateAuditById.get(refEvent.eventId) : null;
        const bestAssessed = getBestRatingForEventIds(item.supportingEventIds, assessmentById);
        const breakdown = scoreIntelligenceFinding({
          evidenceRating: bestAssessed?.rating || null,
          evidenceQuality: refEvent?.evidenceQuality || null,
          supportingSourceIds: item.supportingSourceIds || [],
          referenceDate: item.occurrenceDate || refAudit?.effectiveEventDate || refEvent?.publicationDate || null,
          category,
          text,
          strategicFocus: competitor.strategicFocus || [],
          analysisObjective,
          impactLabel,
          urgencyLabel
        });
        return {
          evidenceQuality: refEvent?.evidenceQuality || null,
          priorityScore: breakdown.overallPriority,
          priorityBreakdown: breakdown
        };
      };

      const scoredMovements = (marketOut.movements || []).map((m) => ({
        ...m,
        ...scoreItem(m, m.strategicSignificance, m.isNewlyDiscoveredOnly ? 'Low' : m.strategicSignificance, m.category, `${m.newState} ${m.description}`)
      }));

      const scoredThreats = (marketOut.threats || []).map((t) => ({
        ...t,
        ...scoreItem(t, t.potentialImpact, t.urgency, t.category, `${t.title} ${t.rationale}`)
      }));

      const scoredOpportunities = (marketOut.opportunities || []).map((o) => ({
        ...o,
        ...scoreItem(o, o.feasibility === 'High' ? 'High' : 'Medium', 'Medium', o.category, `${o.title} ${o.rationale}`)
      }));

      const scoredRecommendations = (strategyOut.recommendations || []).map((r) => ({
        ...r,
        ...scoreItem(r, r.priority, r.priority, r.category, `${r.title} ${r.action} ${r.rationale}`)
      }));

      // Persist Phase 5 strategic entities atomically in PostgreSQL
      let persistedStrategic = { movements: [], threats: [], opportunities: [], predictiveSignals: [], recommendations: [] };
      if (analysisScope !== 'evidence_only') {
        persistedStrategic = await strategicRepository.saveStrategicArtifactsTx({
          competitorId: competitor.id,
          analysisRunId: runRecord.id,
          movements: scoredMovements,
          threats: scoredThreats,
          opportunities: scoredOpportunities,
          predictiveSignals: marketOut.predictiveSignals || [],
          recommendations: scoredRecommendations
        });
      }

      // Optional Strategic Gap Analysis against peer competitors when requested or full scope
      let gapAnalysis = null;
      if (
        analysisScope === 'full' &&
        (options.includeGapAnalysis !== false) &&
        ((comparedCompetitorIds && comparedCompetitorIds.length > 0) || (await competitorService.getAllCompetitors()).length >= 2)
      ) {
        try {
          gapAnalysis = await strategicGapAnalysisService.compareCompetitors({
            subjectCompetitorId: competitor.id,
            comparedCompetitorIds,
            analysisRunId: runRecord.id,
            llmFn: options.gapLlmFn || options.llmFn || null,
            rateLimitCoordinator
          });
        } catch (gapErr) {
          warnings.push(`Comparative gap analysis skipped: ${gapErr?.message}`);
        }
      }

      // Early Warning Alert evaluation from strategic threats & movements
      const alertsGenerated = analysisScope !== 'evidence_only'
        ? await alertEngineService.evaluateStrategicAlerts({
            competitor,
            movements: persistedStrategic.movements.length ? persistedStrategic.movements : scoredMovements,
            threats: persistedStrategic.threats.length ? persistedStrategic.threats : scoredThreats
          })
        : [];

      const prioritizedFeed = buildPrioritizedIntelligenceFeed({
        movements: scoredMovements,
        threats: scoredThreats,
        opportunities: scoredOpportunities,
        recommendations: scoredRecommendations
      });

      const evidenceBasedInterpretations = [
        ...(marketOut.trends || []).map((t) => ({
          title: t.title,
          interpretation: t.description,
          observationStatus: t.observationStatus,
          patternType: t.patternType,
          supportingEventIds: t.supportingEventIds,
          supportingSourceIds: t.supportingSourceIds
        })),
        ...(strategyOut.strengths || []).map((s) => ({
          title: 'Observed Competitive Strength',
          interpretation: s.point,
          observationStatus: 'observed_trend',
          patternType: 'strength',
          supportingEventIds: s.supportingEventIds,
          supportingSourceIds: []
        })),
        ...(strategyOut.weaknesses || []).map((w) => ({
          title: 'Observed Competitive Vulnerability',
          interpretation: w.point,
          observationStatus: 'observed_trend',
          patternType: 'weakness',
          supportingEventIds: w.supportingEventIds,
          supportingSourceIds: []
        }))
      ];

      const uniqueWarnings = Array.from(new Set(warnings.filter(Boolean)));
      const uniqueLimitations = Array.from(new Set([
        ...limitations.filter(Boolean),
        ...(strategyOut.assumptions || []).map((a) => `Assumption: ${a}`)
      ]));

      const allSupportingEventIds = Array.from(new Set(findings.map((f) => f.eventId)));
      const allSupportingSourceIds = Array.from(new Set(findings.map((f) => f.sourceId).filter(Boolean)));
      const agentStatuses = {};
      for (const a of agentExecutions) {
        agentStatuses[a.agentName] = {
          status: a.status,
          durationMs: a.durationMs,
          attemptCount: a.attemptCount,
          retryCount: a.retryCount ?? Math.max(0, (a.attemptCount || 1) - 1),
          retried: Boolean(a.retried || (a.attemptCount || 1) > 1),
          fallbackUsed: Boolean(a.fallbackUsed || a.output?.isFallback || a.output?.fallbackSummary),
          waitDurationMs: a.providerDiagnostics?.waitDurationMs ?? a.providerDiagnostics?.actualRetryDelayMs ?? 0,
          httpStatus: a.providerDiagnostics?.httpStatus ?? null,
          errorCategory: a.providerDiagnostics?.errorCategory ?? null,
          ...(a.executionMode ? { executionMode: a.executionMode } : {}),
          ...(a.reusedEvidence ? { reusedEvidence: a.reusedEvidence } : {}),
          ...(typeof a.freshResearchAttempted === 'boolean' ? { freshResearchAttempted: a.freshResearchAttempted } : {}),
          ...(typeof a.freshResearchSucceeded === 'boolean' ? { freshResearchSucceeded: a.freshResearchSucceeded } : {}),
          ...(a.agentName === 'ResearchAgent' && a.output?.researchTelemetry ? { researchTelemetry: a.output.researchTelemetry } : {}),
          warnings: a.warnings,
          error: a.error,
          ...(a.providerDiagnostics ? { providerDiagnostics: a.providerDiagnostics } : {})
        };
      }

      const rawReport = {
        analysisRunId: runRecord.id,
        competitorId: competitor.id,
        competitorName: competitor.name,
        analysisObjective,
        analysisScope,
        forceFreshResearch,
        researchSummary: {
          mode: researchResult.executionMode || null,
          forceFreshResearch,
          reusedEvidence: researchResult.reusedEvidence || null,
          freshResearchAttempted: researchResult.freshResearchAttempted ?? false,
          freshResearchSucceeded: researchResult.freshResearchSucceeded ?? null,
          telemetry: researchResult.output?.researchTelemetry || null
        },
        status: overallStatus,
        verifiedObservations,
        evidenceBasedInterpretations,
        movements: scoredMovements,
        opportunities: scoredOpportunities,
        threats: scoredThreats,
        predictiveSignals: marketOut.predictiveSignals || [],
        strategicRecommendations: scoredRecommendations,
        strategyFallbackSummary: strategyResult.output?.fallbackSummary || null,
        gapAnalysis,
        prioritizedFeed,
        alertsGeneratedCount: alertsGenerated.length,
        unknownsAndLimitations: uniqueLimitations,
        evidenceSummary: validatedEvidence
          ? {
              totalExamined: validatedEvidence.totalExamined,
              countsByRating: validatedEvidence.countsByRating,
              contradictions: validatedEvidence.contradictions,
              duplicatesDetected: validatedEvidence.duplicatesDetected,
              unverifiedFlags: validatedEvidence.unverifiedFlags
            }
          : null,
        marketTrends: marketOut.trends || [],
        hindsightContext: {
          status: hindsightRes.status,
          retrievedCount: hindsightRes.memories.length,
          competitorIsolated: true
        },
        evidenceReferences: researchResult.evidenceReferences || [],
        agentStatuses,
        warnings: uniqueWarnings,
        generatedAt: new Date().toISOString()
      };

      const reportValidation = validateIntelligenceReport(rawReport);
      if (!reportValidation.valid) {
        throw new Error(`Orchestrator report validation failed: ${reportValidation.errors.join(' ')}`);
      }

      const persistedRun = await analysisRepository.finalizeAnalysisRun(runRecord.id, {
        status: overallStatus,
        researchRunId,
        provider: researchResult.output?.researchTelemetry?.provider || 'multi-agent-orchestrator',
        warnings: uniqueWarnings,
        limitations: uniqueLimitations,
        supportingEventIds: allSupportingEventIds,
        supportingSourceIds: allSupportingSourceIds,
        finalReport: reportValidation.data
      });

      return {
        analysisRunId: runRecord.id,
        status: overallStatus,
        agentStatuses,
        report: reportValidation.data,
        agentExecutions: persistedRun.agentExecutions || agentExecutions,
        warnings: uniqueWarnings,
        limitations: uniqueLimitations
      };
    } catch (err) {
      if (runRecord?.id) {
        await analysisRepository.finalizeAnalysisRun(runRecord.id, {
          status: 'failed',
          researchRunId,
          warnings,
          limitations,
          error: err?.message || 'Intelligence orchestration failed.'
        }).catch(() => {});
      }
      throw err;
    } finally {
      activeAnalysisCompetitors.delete(competitor.id);
    }
  }
};
