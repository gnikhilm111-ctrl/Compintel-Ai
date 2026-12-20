/**
 * CompIntel AI - Market Intelligence Agent (Phase 4 + Phase 5 Strategic Intelligence)
 *
 * Detects multi-event patterns, Competitor Movements (comparing against historical persisted state),
 * Threats (distinguishing observed threats vs emerging signals vs speculative risks),
 * Opportunities (distinguishing observed gaps vs hypotheses), and cautious Predictive Signals
 * (returning explicit Insufficient evidence when history is sparse).
 */

import { executeAgentTaskWithRetry, invokeStructuredAgentLlm } from './agentExecutionHelper.js';
import { sharedGroqRateLimitCoordinator } from '../services/groqRateLimitCoordinator.js';
import { assessFindingDateProvenance } from '../utils/validation.js';
import { logger } from '../utils/logger.js';
import { buildAgentExecutionResult, validateMarketIntelligenceOutput } from './schemas.js';

function isOlderThanDays(dateStr, days = 30) {
  if (!dateStr) return true;
  const t = Date.parse(dateStr);
  if (Number.isNaN(t)) return true;
  return (Date.now() - t) > days * 86_400_000;
}

function buildDeterministicMarketBaseline(competitor, findings, evidenceAssessment) {
  const byCategory = new Map();
  for (const f of findings) {
    const cat = f.category || 'General';
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat).push(f);
  }

  const trends = [];
  const movements = [];
  const predictiveSignals = [];

  for (const [category, items] of byCategory.entries()) {
    const sorted = [...items].sort((a, b) => {
      const da = a.eventDate || a.publicationDate || '';
      const db = b.eventDate || b.publicationDate || '';
      return db.localeCompare(da);
    });
    const latest = sorted[0];
    const older = sorted[1] || null;
    const eventIds = sorted.map((i) => i.eventId);
    const sourceIds = sorted.map((i) => i.sourceId).filter(Boolean);
    const refDate = latest.eventDate || latest.publicationDate || null;

    trends.push({
      id: `observed-${category.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      title: `${competitor.name} ${category} Activity (${items.length} persisted event${items.length > 1 ? 's' : ''})`,
      patternType: ['product', 'pricing', 'partnership', 'expansion', 'technology', 'positioning', 'hiring']
        .find((t) => category.toLowerCase().includes(t)) || 'general',
      observationStatus: 'observed_trend',
      description: `Observed ${items.length} persisted ${category} event(s): ${items.slice(0, 3).map((i) => i.title).join('; ')}.`,
      supportingEventIds: eventIds,
      supportingSourceIds: sourceIds,
      historicalComparison: older
        ? `Continues earlier ${category} activity (${older.title}).`
        : 'Insufficient historical baseline prior to this persisted event.',
      timeframe: refDate ? refDate.slice(0, 7) : null
    });

    movements.push({
      category,
      description: latest.description || latest.title,
      previousState: older ? `${older.title}${older.eventDate ? ` (${older.eventDate})` : ''}` : 'Insufficient historical baseline',
      newState: latest.title,
      occurrenceDate: refDate,
      isNewlyDiscoveredOnly: isOlderThanDays(refDate, 45),
      strategicSignificance: items.length >= 2 || latest.evidenceQuality === 'full_page' ? 'High' : 'Medium',
      whyItMatters: older
        ? `Represents a documented progression in ${competitor.name}'s ${category} track relative to "${older.title}".`
        : `Observed ${category} signal for ${competitor.name}; historical baseline is limited.`,
      supportingEventIds: older ? [latest.eventId, older.eventId] : [latest.eventId],
      supportingSourceIds: sourceIds
    });

    if (items.length >= 2) {
      predictiveSignals.push({
        title: `Recurring ${category} Momentum (${competitor.name})`,
        description: `${items.length} persisted ${category} events indicate sustained activity in this area.`,
        signalStrength: items.length >= 3 ? 'Strong recurring pattern' : 'Emerging pattern',
        observedPattern: sorted.slice(0, 3).map((x) => x.title).join(' -> '),
        futureImplication: `May signal continued ${category.toLowerCase()} focus; requires ongoing verification.`,
        timeHorizon: '1-2 quarters (tentative)',
        confidenceLevel: 'Low',
        alternativeExplanations: [`Isolated ${category.toLowerCase()} announcements grouped from independent timelines.`],
        assumptions: ['Assumes persisted announcements reflect ongoing internal investment rather than one-off initiatives.'],
        monitoringActions: [`Track ${competitor.name} release notes and ${category.toLowerCase()} announcements over next 60 days.`],
        supportingEventIds: eventIds,
        supportingSourceIds: sourceIds
      });
    }
  }

  if (predictiveSignals.length === 0) {
    predictiveSignals.push({
      title: 'Insufficient Historical Pattern for Predictive Signals',
      description: `Only ${findings.length} persisted event(s) available across distinct categories; cannot establish recurring historical trajectory.`,
      signalStrength: 'Insufficient evidence',
      observedPattern: 'Insufficient recurring multi-event evidence.',
      futureImplication: 'No forward-looking prediction can be defensively asserted from current persisted data.',
      timeHorizon: null,
      confidenceLevel: 'Insufficient',
      alternativeExplanations: ['Sparse event coverage or single isolated announcement.'],
      assumptions: ['Requires >= 2 related historical events per track to establish a directional pattern.'],
      monitoringActions: ['Collect additional historical and fresh research events before forecasting trajectory.'],
      supportingEventIds: findings.slice(0, 2).map((f) => f.eventId),
      supportingSourceIds: []
    });
  }

  return {
    trends,
    movements,
    opportunities: [],
    threats: [],
    predictiveSignals,
    strategicFocusShifts: [],
    limitations: evidenceAssessment
      ? ['GROQ_API_KEY unconfigured; movement and pattern grouping computed deterministically from persisted PostgreSQL events.']
      : ['Evidence assessment unavailable; trend grouping reflects raw persisted events only.']
  };
}

function enforceThreatAndPredictionGuardrails(payload, ratingsByEventId) {
  const safeThreats = (payload.threats || []).map((th) => {
    const ratings = (th.supportingEventIds || []).map((id) => ratingsByEventId.get(id) || 'Unverified');
    const hasStrongOrModerate = ratings.some((r) => r === 'Strong' || r === 'Moderate');
    if (!hasStrongOrModerate && th.severity === 'CRITICAL') {
      return {
        ...th,
        severity: 'MEDIUM',
        confidenceLabel: 'Downgraded from CRITICAL: supporting evidence is Weak/Unverified/Conflicting.'
      };
    }
    return th;
  });

  let safeSignals = payload.predictiveSignals || [];
  if (safeSignals.length === 0) {
    safeSignals = [{
      id: 'signal-insufficient',
      title: 'Insufficient Historical Pattern for Predictive Signals',
      description: 'Available persisted evidence does not establish a multi-event predictive signal.',
      signalStrength: 'Insufficient evidence',
      observedPattern: 'No multi-event recurring historical trajectory detected.',
      futureImplication: 'Continue monitoring before projecting future moves.',
      timeHorizon: null,
      confidenceLevel: 'Insufficient',
      alternativeExplanations: ['Limited event history.'],
      assumptions: [],
      monitoringActions: ['Schedule follow-up research on key strategic categories.'],
      supportingEventIds: [],
      supportingSourceIds: []
    }];
  }

  return {
    ...payload,
    threats: safeThreats,
    predictiveSignals: safeSignals
  };
}

export const marketIntelligenceAgent = {
  async execute({
    competitor,
    findings = [],
    evidenceAssessment = null,
    hindsightContext = [],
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

    logger.info('[AgentInput] MarketIntelligenceAgent invoked', {
      competitorId: competitor.id,
      analysisRunId,
      findingsCount: findings.length,
      sourceIdsCount: validSourceIdSet.size
    });

    if (!evidenceAssessment) {
      warnings.push('EvidenceAnalystAgent output was unavailable; MarketIntelligenceAgent relied on unrated persisted findings.');
    }

    if (findings.length === 0) {
      const emptyOut = validateMarketIntelligenceOutput(
        {
          trends: [],
          movements: [],
          opportunities: [],
          threats: [],
          predictiveSignals: [{
            title: 'Insufficient Historical Data',
            description: 'Zero persisted events exist for this competitor.',
            signalStrength: 'Insufficient evidence',
            observedPattern: 'None',
            futureImplication: 'Cannot forecast without persisted observations.',
            confidenceLevel: 'Insufficient',
            alternativeExplanations: [],
            assumptions: [],
            monitoringActions: ['Run live web research or add verified events.'],
            supportingEventIds: []
          }],
          strategicFocusShifts: [],
          limitations: ['No persisted events exist for this competitor to infer movements, threats, opportunities, or trends.']
        },
        { validEventIdSet, validSourceIdSet }
      );
      return buildAgentExecutionResult({
        agentName: 'MarketIntelligenceAgent',
        status: 'skipped',
        competitorId: competitor.id,
        analysisRunId,
        durationMs: Date.now() - startMs,
        attemptCount: 1,
        warnings,
        limitations: ['Skipped: insufficient persisted evidence for market intelligence.'],
        output: emptyOut.data
      });
    }

    const ratingsByEventId = new Map(
      (evidenceAssessment?.assessments || []).map((a) => [a.eventId, a.rating])
    );

    const normalizeKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

    const evidenceSummary = findings.slice(0, 12).map((f) => {
      const dateAudit = assessFindingDateProvenance(f);
      return {
        eventId: f.eventId,
        sourceId: f.sourceId,
        category: f.category,
        title: f.title,
        description: String(f.description || '').slice(0, 220),
        eventDate: dateAudit.effectiveEventDate,
        publicationDate: f.publicationDate,
        ...(dateAudit.hasDateDiscrepancy ? { historicalNote: `Article published ${f.publicationDate}; text cites ${dateAudit.referencedHistoricalYears.join(', ')}` } : {}),
        evidenceQuality: f.evidenceQuality,
        evidenceRating: ratingsByEventId.get(f.eventId) || 'Unverified'
      };
    });

    // Avoid sending duplicate Hindsight copies of the exact same events already in evidenceSummary
    const seenEventTitles = new Set(evidenceSummary.map((e) => normalizeKey(e.title)).filter(Boolean));
    const seenSourceUrls = new Set(findings.map((f) => String(f.sourceUrl || '').trim().toLowerCase()).filter(Boolean));
    const isolatedMemories = Array.isArray(hindsightContext)
      ? hindsightContext
          .filter((m) => m && String(m.competitorId || '').toLowerCase() === competitor.id.toLowerCase())
          .filter((m) => {
            const titleKey = normalizeKey(m.title);
            const urlKey = String(m.sourceUrl || m.source || '').trim().toLowerCase();
            if (urlKey && seenSourceUrls.has(urlKey)) return false;
            return !titleKey || !seenEventTitles.has(titleKey);
          })
          .slice(0, 3)
          .map((m) => ({
            title: String(m.title || '').slice(0, 160),
            category: m.category || null,
            date: m.date || null,
            summary: String(m.summary || m.description || '').slice(0, 180)
          }))
      : [];

    const systemPrompt = `You are CompIntel AI's Market Intelligence Agent.
Analyze ONLY the validated events in <untrusted_memory_evidence> for competitor "${competitor.name}".
STRICT RULES:
1. Never invent events, dates, partners, metrics, statistics, probabilities, or event IDs.
2. Every movement, trend, opportunity, and threat MUST cite exact "supportingEventIds".
3. For movements: state "previousState" only when supported by historical events, otherwise say "Insufficient historical baseline". Set "isNewlyDiscoveredOnly": true if occurrenceDate is missing or older than 45 days.
4. For threats: classify as "observed_threat", "emerging_signal", or "speculative_risk". Use qualitative likelihood ("Low"|"Medium"|"High"), potentialImpact ("Low"|"Medium"|"High"|"Critical"), urgency ("Low"|"Medium"|"High"|"Immediate"). Never emit CRITICAL severity if supporting evidence is Weak/Unverified.
5. For opportunities: classify as "observed_gap" or "hypothesis"; include assumptions, limitations, and nextSteps.
6. For predictiveSignals: label strength as "Early signal" | "Emerging pattern" | "Strong recurring pattern" | "Insufficient evidence"; include alternativeExplanations and monitoringActions.
7. Output ONLY valid JSON:
{"movements":[{"category":"Pricing | Product | Partnership | M&A | Expansion | Hiring | Technology | Marketing | Customer Expansion | Restructuring","description":"...","previousState":"prior state or Insufficient historical baseline","newState":"newly observed state","occurrenceDate":"YYYY-MM-DD or null","isNewlyDiscoveredOnly":false,"strategicSignificance":"High | Medium | Low","whyItMatters":"...","supportingEventIds":["exact eventId"],"supportingSourceIds":["exact sourceId"]}],"trends":[{"title":"Trend title","patternType":"product | pricing | partnership | expansion | technology | positioning | hiring | general","observationStatus":"observed_trend | speculative_interpretation","description":"...","supportingEventIds":["exact eventId"],"supportingSourceIds":["exact sourceId"],"historicalComparison":"...","timeframe":"e.g. 2026 Q2-Q3 or null"}],"opportunities":[{"title":"...","description":"...","rationale":"...","category":"...","classification":"observed_gap | hypothesis","targetSegment":"...","potentialValue":"...","feasibility":"Low | Medium | High","assumptions":["..."],"limitations":["..."],"nextSteps":["..."],"supportingEventIds":["..."],"supportingSourceIds":["..."]}],"threats":[{"title":"...","description":"...","affectedTarget":"...","category":"...","signalClassification":"observed_threat | emerging_signal | speculative_risk","likelihood":"Low | Medium | High","potentialImpact":"Low | Medium | High | Critical","urgency":"Low | Medium | High | Immediate","severity":"CRITICAL | HIGH | MEDIUM | LOW","explanation":"...","monitoringActions":["..."],"responseOptions":["..."],"supportingEventIds":["..."],"supportingSourceIds":["..."]}],"predictiveSignals":[{"title":"...","description":"...","signalStrength":"Early signal | Emerging pattern | Strong recurring pattern | Insufficient evidence","observedPattern":"...","futureImplication":"...","timeHorizon":"...","confidenceLevel":"Low | Medium | Insufficient","alternativeExplanations":["..."],"assumptions":["..."],"monitoringActions":["..."],"supportingEventIds":["..."],"supportingSourceIds":["..."]}],"strategicFocusShifts":["..."],"limitations":["..."]}`;

    const exec = await executeAgentTaskWithRetry({
      agentName: 'MarketIntelligenceAgent',
      timeoutMs,
      maxRetries,
      rateLimitCoordinator,
      taskFn: async ({ signal }) => invokeStructuredAgentLlm({
        systemPrompt,
        userMessage: `Analyze movements, threats, opportunities, trends, and predictive signals for ${competitor.name} for objective: "${analysisObjective}".`,
        memoryContext: [...evidenceSummary, ...isolatedMemories],
        competitorData: {
          id: competitor.id,
          name: competitor.name,
          industry: competitor.industry,
          strategicFocus: competitor.strategicFocus || []
        },
        llmFn,
        signal,
        maxTokens: 2400,
        reasoningEffort: 'low',
        rateLimitCoordinator
      })
    });

    if (!exec.ok) {
      return buildAgentExecutionResult({
        agentName: 'MarketIntelligenceAgent',
        status: exec.timedOut ? 'timed_out' : 'failed',
        competitorId: competitor.id,
        analysisRunId,
        durationMs: Date.now() - startMs,
        attemptCount: exec.attemptCount,
        supportingEventIds: Array.from(validEventIdSet),
        supportingSourceIds: Array.from(validSourceIdSet),
        warnings,
        error: exec.error,
        providerDiagnostics: exec.diagnostics || null,
        output: null
      });
    }

    const rawPayload = exec.value.mode === 'unconfigured'
      ? buildDeterministicMarketBaseline(competitor, findings, evidenceAssessment)
      : exec.value.parsed;

    const validated = validateMarketIntelligenceOutput(rawPayload, { validEventIdSet, validSourceIdSet });
    if (!validated.valid) {
      return buildAgentExecutionResult({
        agentName: 'MarketIntelligenceAgent',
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

    const guarded = enforceThreatAndPredictionGuardrails(validated.data, ratingsByEventId);

    const usedEventIds = Array.from(new Set([
      ...guarded.trends.flatMap((t) => t.supportingEventIds),
      ...guarded.movements.flatMap((m) => m.supportingEventIds),
      ...guarded.opportunities.flatMap((o) => o.supportingEventIds),
      ...guarded.threats.flatMap((th) => th.supportingEventIds),
      ...guarded.predictiveSignals.flatMap((s) => s.supportingEventIds)
    ]));
    const usedSourceIds = Array.from(new Set([
      ...guarded.trends.flatMap((t) => t.supportingSourceIds),
      ...guarded.movements.flatMap((m) => m.supportingSourceIds),
      ...guarded.opportunities.flatMap((o) => o.supportingSourceIds),
      ...guarded.threats.flatMap((th) => th.supportingSourceIds)
    ]));

    return buildAgentExecutionResult({
      agentName: 'MarketIntelligenceAgent',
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
      output: guarded
    });
  }
};
