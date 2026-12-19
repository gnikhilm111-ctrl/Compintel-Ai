/**
 * CompIntel AI - Strategy Agent Coordinator (Phase 4 + Phase 5 Actionable Decision Support)
 *
 * Interprets validated evidence, competitor movements, opportunities, and threats to
 * produce actionable, evidence-linked StrategicRecommendations without generic advice or
 * fabricated financial/ROI forecasts.
 */

import { executeAgentTaskWithRetry, invokeStructuredAgentLlm } from './agentExecutionHelper.js';
import { logger } from '../utils/logger.js';
import { buildAgentExecutionResult, validateStrategyOutput } from './schemas.js';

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
    maxRetries = 1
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

    const contextPayload = {
      objective: analysisObjective,
      findings: findings.slice(0, 10).map((f) => ({
        eventId: f.eventId,
        sourceId: f.sourceId,
        title: f.title,
        category: f.category,
        description: String(f.description || '').slice(0, 240),
        evidenceQuality: f.evidenceQuality,
        eventDate: f.eventDate,
        publicationDate: f.publicationDate
      })),
      evidenceRatings: (evidenceAssessment?.assessments || []).slice(0, 10).map((a) => ({
        eventId: a.eventId,
        rating: a.rating
      })),
      movements: marketIntelligence?.movements || [],
      marketTrends: marketIntelligence?.trends || [],
      opportunities: marketIntelligence?.opportunities || [],
      threats: marketIntelligence?.threats || []
    };

    const systemPrompt = `You are CompIntel AI's Strategy Agent.
Synthesize validated competitive findings, movements, opportunities, and threats for "${competitor.name}" into concrete, evidence-linked strategic responses.
STRICT RULES:
1. NEVER emit generic business advice ("improve marketing", etc.). Every strength, weakness, and recommendation MUST cite exact supportingEventIds from the input.
2. NEVER invent ROI, revenue numbers, or percentage performance forecasts.
3. Classify every recommendation into a concrete category: Product strategy | Pricing strategy | Market expansion | Technology investment | Marketing and positioning | Partnerships | Customer retention | Competitive differentiation.
4. State businessObjective, expectedBenefit (qualitative), potentialRisks, complexity (Low|Medium|High), actionable nextSteps, assumptions, limitations, and measurable successIndicators.
5. Output ONLY valid JSON:
{
  "strengths": [{ "point": "...", "supportingEventIds": ["exact eventId"] }],
  "weaknesses": [{ "point": "...", "supportingEventIds": ["exact eventId"] }],
  "recommendations": [
    {
      "title": "Actionable response title",
      "category": "Product strategy | Pricing strategy | Market expansion | Technology investment | Marketing and positioning | Partnerships | Customer retention | Competitive differentiation",
      "businessObjective": "Clear business objective",
      "description": "Detailed actionable strategic move",
      "action": "Specific step to execute",
      "rationale": "Why this matters based on cited evidence",
      "relevance": "Link to threats or opportunities",
      "expectedBenefit": "Qualitative strategic value (no invented ROI)",
      "potentialRisks": ["concrete execution risk"],
      "complexity": "Low | Medium | High",
      "priority": "HIGH | MEDIUM | LOW",
      "nextSteps": ["step 1", "step 2"],
      "successIndicators": ["measurable indicator without invented targets"],
      "relatedThreatTitles": ["matching threat title if any"],
      "relatedOpportunityTitles": ["matching opportunity title if any"],
      "supportingEventIds": ["exact eventId"],
      "supportingSourceIds": ["exact sourceId"],
      "assumptions": ["explicit assumption"],
      "limitations": ["evidence gap or caveat"]
    }
  ],
  "assumptions": ["overall strategic assumption"],
  "limitations": ["overall uncertainty or missing data"]
}`;

    const exec = await executeAgentTaskWithRetry({
      agentName: 'StrategyAgent',
      timeoutMs,
      maxRetries,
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
        signal
      })
    });

    if (!exec.ok) {
      return buildAgentExecutionResult({
        agentName: 'StrategyAgent',
        status: exec.timedOut ? 'timed_out' : 'failed',
        competitorId: competitor.id,
        analysisRunId,
        durationMs: Date.now() - startMs,
        attemptCount: exec.attemptCount,
        warnings,
        error: exec.error,
        providerDiagnostics: exec.diagnostics || null,
        output: null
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
      supportingEventIds: usedEventIds,
      supportingSourceIds: usedSourceIds,
      warnings,
      limitations: [...limitations, ...validated.data.limitations],
      providerDiagnostics: exec.diagnostics || null,
      output: validated.data
    });
  }
};
