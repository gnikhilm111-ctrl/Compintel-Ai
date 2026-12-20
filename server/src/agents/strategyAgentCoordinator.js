/**
 * CompIntel AI - Strategy Agent Coordinator (Phase 4 + Phase 5 Actionable Decision Support)
 *
 * Interprets validated evidence, competitor movements, opportunities, and threats to
 * produce actionable, evidence-linked StrategicRecommendations without generic advice or
 * fabricated financial/ROI forecasts.
 */

import { executeAgentTaskWithRetry, invokeStructuredAgentLlm } from './agentExecutionHelper.js';
import { sharedGroqRateLimitCoordinator } from '../services/groqRateLimitCoordinator.js';
import { logger } from '../utils/logger.js';
import { buildAgentExecutionResult, deepFreeze, validateStrategyOutput } from './schemas.js';

function buildFallbackStrategySummary({
  competitor,
  findings = [],
  evidenceAssessment = null,
  marketIntelligence = null,
  error = null,
  diagnostics = null
}) {
  const ratingsByEventId = new Map(
    (evidenceAssessment?.assessments || []).map((a) => [a.eventId, a.rating])
  );

  const counts = evidenceAssessment?.countsByRating || findings.reduce(
    (acc, f) => {
      if (f.evidenceQuality === 'full_page') acc.Strong += 1;
      else if (f.evidenceQuality === 'manual') acc.Moderate += 1;
      else if (f.sourceUrl) acc.Weak += 1;
      else acc.Unverified += 1;
      return acc;
    },
    { Strong: 0, Moderate: 0, Weak: 0, Conflicting: 0, Unverified: 0 }
  );

  const preservedFindings = findings.slice(0, 6).map((f) => ({
    eventId: f.eventId,
    sourceId: f.sourceId || null,
    title: f.title,
    category: f.category,
    date: f.eventDate || f.publicationDate || null,
    evidenceQuality: f.evidenceQuality,
    rating: ratingsByEventId.get(f.eventId) || (f.sourceUrl ? 'Weak' : 'Unverified')
  }));

  const preservedMovements = (marketIntelligence?.movements || []).slice(0, 4).map((m) => ({
    category: m.category,
    headline: m.newState || m.description,
    significance: m.strategicSignificance,
    supportingEventIds: m.supportingEventIds || []
  }));
  const preservedThreats = (marketIntelligence?.threats || []).slice(0, 3).map((t) => ({
    title: t.title,
    severity: t.severity,
    supportingEventIds: t.supportingEventIds || []
  }));
  const preservedOpportunities = (marketIntelligence?.opportunities || []).slice(0, 3).map((o) => ({
    title: o.title,
    feasibility: o.feasibility,
    supportingEventIds: o.supportingEventIds || []
  }));

  const httpStatus = diagnostics?.httpStatus ?? null;
  const errCategory = diagnostics?.errorCategory || null;
  const retryWaitMs = diagnostics?.waitDurationMs ?? diagnostics?.actualRetryDelayMs ?? 0;
  const requestedDelayMs = diagnostics?.requestedRetryDelayMs ?? diagnostics?.retryAfterMs ?? null;

  let reason = error || 'StrategyAgent LLM synthesis failed after bounded retries.';
  if (httpStatus === 429 && errCategory === 'rate_limit') {
    reason = `StrategyAgent could not complete due to Groq HTTP 429 rate limiting${requestedDelayMs ? ` (provider retryAfter=${requestedDelayMs}ms, waited=${retryWaitMs}ms)` : ''}.`;
  } else if (errCategory === 'timeout_or_abort') {
    reason = 'StrategyAgent timed out before receiving a completed LLM response.';
  }

  return deepFreeze({
    isFallback: true,
    source: 'deterministic_evidence_fallback',
    label: 'Fallback Evidence Summary (Not LLM-Generated Strategy)',
    competitorId: competitor.id,
    competitorName: competitor.name,
    reason,
    httpStatus,
    errorCategory: errCategory,
    evidenceCoverage: {
      totalEvents: findings.length,
      strongCount: counts.Strong || 0,
      moderateCount: counts.Moderate || 0,
      weakCount: counts.Weak || 0,
      conflictingCount: counts.Conflicting || 0,
      unverifiedCount: counts.Unverified || 0
    },
    preservedFindings,
    preservedSignals: {
      movements: preservedMovements,
      threats: preservedThreats,
      opportunities: preservedOpportunities
    },
    limitations: [
      'Generated deterministically from validated upstream findings and market intelligence because StrategyAgent LLM synthesis did not succeed.',
      'Contains zero AI-synthesized strategic recommendations, strengths, or weaknesses.'
    ]
  });
}

function compactContextForStrategy(findings = [], evidenceAssessment = null, marketIntelligence = null, analysisObjective = '') {
  const ratingsByEventId = new Map(
    (evidenceAssessment?.assessments || []).map((a) => [a.eventId, a.rating])
  );

  const referencedInMarket = new Set([
    ...(marketIntelligence?.movements || []).flatMap((m) => m.supportingEventIds || []),
    ...(marketIntelligence?.trends || []).flatMap((t) => t.supportingEventIds || []),
    ...(marketIntelligence?.opportunities || []).flatMap((o) => o.supportingEventIds || []),
    ...(marketIntelligence?.threats || []).flatMap((th) => th.supportingEventIds || [])
  ]);

  const findingsPayload = findings.slice(0, 10).map((f) => {
    const entry = {
      eventId: f.eventId,
      sourceId: f.sourceId,
      title: f.title,
      category: f.category,
      quality: f.evidenceQuality,
      rating: ratingsByEventId.get(f.eventId) || (f.sourceUrl ? 'Weak' : 'Unverified'),
      date: f.eventDate || f.publicationDate || null
    };
    if (!marketIntelligence || !referencedInMarket.has(f.eventId)) {
      entry.summary = String(f.description || '').slice(0, 140);
    }
    return entry;
  });

  const payload = {
    objective: analysisObjective,
    findings: findingsPayload
  };

  if (marketIntelligence) {
    payload.movements = (marketIntelligence.movements || []).slice(0, 6).map((m) => ({
      category: m.category,
      newState: m.newState,
      previousState: m.previousState,
      significance: m.strategicSignificance,
      whyItMatters: String(m.whyItMatters || '').slice(0, 200),
      date: m.occurrenceDate || null,
      supportingEventIds: m.supportingEventIds || [],
      supportingSourceIds: m.supportingSourceIds || []
    }));
    payload.trends = (marketIntelligence.trends || []).slice(0, 5).map((t) => ({
      title: t.title,
      patternType: t.patternType,
      status: t.observationStatus,
      description: String(t.description || '').slice(0, 200),
      supportingEventIds: t.supportingEventIds || [],
      supportingSourceIds: t.supportingSourceIds || []
    }));
    payload.opportunities = (marketIntelligence.opportunities || []).slice(0, 5).map((o) => ({
      title: o.title,
      classification: o.classification,
      category: o.category,
      feasibility: o.feasibility,
      rationale: String(o.rationale || o.description || '').slice(0, 220),
      supportingEventIds: o.supportingEventIds || [],
      supportingSourceIds: o.supportingSourceIds || []
    }));
    payload.threats = (marketIntelligence.threats || []).slice(0, 5).map((th) => ({
      title: th.title,
      category: th.category,
      severity: th.severity,
      urgency: th.urgency,
      classification: th.signalClassification,
      rationale: String(th.rationale || th.explanation || th.description || '').slice(0, 220),
      supportingEventIds: th.supportingEventIds || [],
      supportingSourceIds: th.supportingSourceIds || []
    }));
  }

  return payload;
}

export const multiAgentStrategyAgent = {
  async execute({
    competitor,
    findings = [],
    evidenceAssessment = null,
    marketIntelligence = null,
    analysisObjective,
    analysisRunId,
    llmFn = null,
    timeoutMs = 15_000,
    maxRetries = 1,
    rateLimitCoordinator = sharedGroqRateLimitCoordinator
  }) {
    const startMs = Date.now();
    const validEventIdSet = new Set(findings.map((f) => f.eventId));
    const validSourceIdSet = new Set(findings.map((f) => f.sourceId).filter(Boolean));
    const warnings = [];
    const limitations = [];

    logger.info('[AgentInput] StrategyAgent invoked', {
      competitorId: competitor.id,
      analysisRunId,
      findingsCount: findings.length,
      sourceIdsCount: validSourceIdSet.size
    });

    if (!evidenceAssessment) {
      warnings.push('Evidence assessments unavailable; StrategyAgent operating with reduced confidence.');
    }
    if (!marketIntelligence) {
      warnings.push('Market intelligence patterns unavailable; recommendations rely solely on raw findings.');
    }

    if (findings.length === 0) {
      const emptyStrategy = validateStrategyOutput(
        {
          strengths: [],
          weaknesses: [],
          recommendations: [],
          assumptions: [],
          limitations: ['Insufficient persisted evidence to recommend strategic responses.']
        },
        { validEventIdSet, validSourceIdSet }
      );
      return buildAgentExecutionResult({
        agentName: 'StrategyAgent',
        status: 'skipped',
        competitorId: competitor.id,
        analysisRunId,
        durationMs: Date.now() - startMs,
        attemptCount: 1,
        warnings,
        limitations: ['Skipped: insufficient persisted evidence to generate strategic recommendations.'],
        output: emptyStrategy.data
      });
    }

    const contextPayload = compactContextForStrategy(
      findings,
      evidenceAssessment,
      marketIntelligence,
      analysisObjective
    );

    const systemPrompt = `You are CompIntel AI's Strategy Agent.
Synthesize validated competitive findings, movements, opportunities, and threats for "${competitor.name}" into concrete, evidence-linked strategic responses.
STRICT RULES:
1. NEVER emit generic business advice ("improve marketing", etc.). Every strength, weakness, and recommendation MUST cite exact supportingEventIds from findings.
2. NEVER invent ROI, revenue numbers, or percentage performance forecasts.
3. Classify every recommendation into: Product strategy | Pricing strategy | Market expansion | Technology investment | Marketing and positioning | Partnerships | Customer retention | Competitive differentiation.
4. State businessObjective, expectedBenefit (qualitative), potentialRisks, complexity (Low|Medium|High), actionable nextSteps, assumptions, limitations, and measurable successIndicators.
5. Output ONLY valid JSON:
{"strengths":[{"point":"...","supportingEventIds":["exact eventId"]}],"weaknesses":[{"point":"...","supportingEventIds":["exact eventId"]}],"recommendations":[{"title":"Actionable response title","category":"Product strategy | Pricing strategy | Market expansion | Technology investment | Marketing and positioning | Partnerships | Customer retention | Competitive differentiation","businessObjective":"Clear business objective","description":"Detailed actionable strategic move","action":"Specific step to execute","rationale":"Why this matters based on cited evidence","relevance":"Link to threats or opportunities","expectedBenefit":"Qualitative strategic value (no invented ROI)","potentialRisks":["concrete execution risk"],"complexity":"Low | Medium | High","priority":"HIGH | MEDIUM | LOW","nextSteps":["step 1","step 2"],"successIndicators":["measurable indicator without invented targets"],"relatedThreatTitles":["matching threat title if any"],"relatedOpportunityTitles":["matching opportunity title if any"],"supportingEventIds":["exact eventId"],"supportingSourceIds":["exact sourceId"],"assumptions":["explicit assumption"],"limitations":["evidence gap or caveat"]}],"assumptions":["overall strategic assumption"],"limitations":["overall uncertainty or missing data"]}`;

    const exec = await executeAgentTaskWithRetry({
      agentName: 'StrategyAgent',
      timeoutMs,
      maxRetries,
      rateLimitCoordinator,
      taskFn: async ({ signal }) => invokeStructuredAgentLlm({
        systemPrompt,
        userMessage: `Produce evidence-grounded strategic recommendations for ${competitor.name} addressing: "${analysisObjective}".`,
        memoryContext: [contextPayload],
        competitorData: {
          id: competitor.id,
          name: competitor.name,
          industry: competitor.industry
        },
        llmFn,
        signal,
        maxTokens: 2400,
        reasoningEffort: 'low',
        rateLimitCoordinator
      })
    });

    if (!exec.ok) {
      const fallbackSummary = buildFallbackStrategySummary({
        competitor,
        findings,
        evidenceAssessment,
        marketIntelligence,
        error: exec.error,
        diagnostics: exec.diagnostics || null
      });
      const fallbackOutput = deepFreeze({
        strengths: [],
        weaknesses: [],
        recommendations: [],
        assumptions: ['StrategyAgent LLM synthesis failed; only validated upstream evidence was summarized.'],
        limitations: fallbackSummary.limitations,
        isFallback: true,
        fallbackSummary
      });

      return buildAgentExecutionResult({
        agentName: 'StrategyAgent',
        status: exec.timedOut ? 'timed_out' : 'failed',
        competitorId: competitor.id,
        analysisRunId,
        durationMs: Date.now() - startMs,
        attemptCount: exec.attemptCount,
        fallbackUsed: true,
        supportingEventIds: Array.from(validEventIdSet),
        supportingSourceIds: Array.from(validSourceIdSet),
        warnings: [
          ...warnings,
          'StrategyAgent LLM failed after bounded retries; preserved evidence-only fallback summary instead of LLM recommendations.'
        ],
        limitations: [...limitations, ...fallbackSummary.limitations],
        error: exec.error,
        providerDiagnostics: exec.diagnostics || null,
        output: fallbackOutput
      });
    }

    const rawPayload = exec.value.mode === 'unconfigured'
      ? {
          strengths: [],
          weaknesses: [],
          recommendations: [],
          assumptions: ['GROQ_API_KEY is not configured; automated strategic synthesis was not generated.'],
          limitations: ['Configure GROQ_API_KEY in server/.env to generate LLM-powered strategic recommendations.']
        }
      : exec.value.parsed;

    const validated = validateStrategyOutput(rawPayload, { validEventIdSet, validSourceIdSet });
    if (!validated.valid) {
      return buildAgentExecutionResult({
        agentName: 'StrategyAgent',
        status: 'failed',
        competitorId: competitor.id,
        analysisRunId,
        durationMs: Date.now() - startMs,
        attemptCount: exec.attemptCount,
        error: validated.reason,
        providerDiagnostics: exec.diagnostics || null,
        output: null
      });
    }

    const usedEventIds = Array.from(new Set([
      ...validated.data.recommendations.flatMap((r) => r.supportingEventIds),
      ...validated.data.strengths.flatMap((s) => s.supportingEventIds),
      ...validated.data.weaknesses.flatMap((w) => w.supportingEventIds)
    ]));
    const usedSourceIds = Array.from(new Set(
      validated.data.recommendations.flatMap((r) => r.supportingSourceIds)
    ));

    return buildAgentExecutionResult({
      agentName: 'StrategyAgent',
      status: 'completed',
      competitorId: competitor.id,
      analysisRunId,
      durationMs: Date.now() - startMs,
      attemptCount: exec.attemptCount,
      fallbackUsed: exec.value.mode === 'unconfigured',
      supportingEventIds: usedEventIds,
      supportingSourceIds: usedSourceIds,
      warnings,
      limitations: [...limitations, ...validated.data.limitations],
      providerDiagnostics: exec.diagnostics || null,
      output: validated.data
    });
  }
};
