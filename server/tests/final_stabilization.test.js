/**
 * CompIntel AI - Final Stabilization Regression Tests (Missions A, B, D, H)
 *
 * Covers:
 *  1. Normal evidence reuse returns `reused` status with originalCollectedAt & reusedEventCount
 *  2. Cancelled/failed research runs are NOT mistakenly reused as recent persisted evidence
 *  3. Force-fresh research bypasses 24h reuse, executes provider, and returns `failed` (never silent success) on error
 *  4. Proportional Groq token headroom calculation avoids 58s full-bucket stalls when enough headroom refills sooner
 *  5. reasoning_effort: 'low' forwarded on reasoning models with safe 400 fallback for non-reasoning models
 *  6. Historical date provenance check flags 2026 publicationDate vs 2002 historical event text accurately
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { researchAgent } from '../src/agents/researchAgent.js';
import { intelligenceOrchestrator } from '../src/agents/intelligenceOrchestrator.js';
import { liveResearchService, validateExtractedResearchEvent } from '../src/services/liveResearchService.js';
import { createGroqRateLimitCoordinator, resetSharedGroqRateLimitCoordinator } from '../src/services/groqRateLimitCoordinator.js';
import { llmService, getGroqClient } from '../src/services/llmService.js';
import { assessFindingDateProvenance } from '../src/utils/validation.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

describe('Final Stabilization Regression Tests', () => {
  const savedEnv = { ...process.env };
  let mockDb;

  before(() => {
    process.env.NODE_ENV = 'test';
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  after(() => {
    uninstallMockPrisma();
    resetSharedGroqRateLimitCoordinator();
    process.env = savedEnv;
  });

  beforeEach(() => {
    resetSharedGroqRateLimitCoordinator();
    process.env.NODE_ENV = 'test';
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_MODEL;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  it('1. marks ResearchAgent as reused with originalCollectedAt and reusedEventCount in normal mode (<24h)', async () => {
    const collectedAt = new Date(Date.now() - 2 * 3600 * 1000);
    const savedRun = await mockDb.researchRun.create({
      data: {
        id: 'run-reusable-1',
        competitorId: 'novastack',
        provider: 'tavily',
        status: 'partial',
        startedAt: collectedAt,
        completedAt: collectedAt
      }
    });
    await mockDb.competitiveEvent.create({
      data: {
        id: 'evt-reuse-1',
        competitorId: 'novastack',
        title: 'NovaStack Edge Update',
        normalizedTitle: 'novastack edge update',
        description: 'NovaStack deployed edge caching update.',
        category: 'Feature',
        evidenceQuality: 'full_page',
        sourceUrl: 'https://novastack.example.com/edge'
      }
    });

    let providerCalled = false;
    const out = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Assess recent NovaStack updates',
        analysisScope: 'full',
        forceFreshResearch: false
      },
      {
        provider: {
          name: 'mock-tavily',
          async search() {
            providerCalled = true;
            return { status: 'ok', results: [] };
          }
        },
        evidenceLlmFn: async () => ({
          ok: true,
          content: JSON.stringify({
            assessments: [{ eventId: 'evt-reuse-1', rating: 'Strong', ratingRationale: 'Verified' }],
            contradictions: [],
            unverifiedFlags: []
          })
        }),
        marketLlmFn: async () => ({
          ok: true,
          content: JSON.stringify({
            movements: [],
            trends: [{ title: 'Edge Caching', patternType: 'product', observationStatus: 'observed_trend', description: 'Edge cache rollout.', supportingEventIds: ['evt-reuse-1'] }],
            opportunities: [],
            threats: [],
            predictiveSignals: [],
            strategicFocusShifts: [],
            limitations: []
          })
        }),
        strategyLlmFn: async () => ({
          ok: true,
          content: JSON.stringify({ strengths: [], weaknesses: [], recommendations: [], assumptions: [], limitations: [] })
        }),
        includeGapAnalysis: false
      }
    );

    assert.equal(providerCalled, false, 'Normal mode with <24h run must reuse persisted evidence without calling Tavily');
    assert.equal(out.status, 'completed');
    assert.equal(out.agentStatuses.ResearchAgent.status, 'reused');
    assert.equal(out.agentStatuses.ResearchAgent.executionMode, 'reused_evidence');
    assert.equal(out.agentStatuses.ResearchAgent.reusedEvidence.reused, true);
    assert.equal(out.agentStatuses.ResearchAgent.reusedEvidence.reusedEventCount, 1);
    assert.equal(
      out.agentStatuses.ResearchAgent.reusedEvidence.originalCollectedAt,
      new Date(savedRun.completedAt || savedRun.startedAt).toISOString()
    );
    assert.equal(out.report.researchSummary.reusedEvidence.reusedEventCount, 1);
  });

  it('2. does not treat cancelled or failed ResearchRun entries as fresh reusable baseline', async () => {
    await mockDb.competitiveEvent.create({
      data: {
        id: 'evt-stale-1',
        competitorId: 'novastack',
        title: 'Old NovaStack Signal',
        normalizedTitle: 'old novastack signal',
        description: 'Older persisted signal.',
        category: 'Product',
        evidenceQuality: 'full_page',
        sourceUrl: 'https://novastack.example.com/old'
      }
    });

    let searchCalled = false;
    const res = await researchAgent.execute({
      competitor: { id: 'novastack', name: 'NovaStack', category: 'Cloud' },
      existingEvents: [{ id: 'evt-stale-1', title: 'Old NovaStack Signal' }],
      recentResearchRuns: [
        { id: 'run-cancelled', status: 'cancelled', startedAt: new Date() },
        { id: 'run-failed', status: 'provider_error', startedAt: new Date() }
      ],
      analysisRunId: 'analysis-ignore-cancelled',
      forceFreshResearch: false,
      provider: {
        name: 'tavily',
        async search() {
          searchCalled = true;
          return { status: 'ok', results: [] };
        }
      }
    });

    assert.equal(searchCalled, true, 'Cancelled/provider_error runs must not suppress live research');
    assert.equal(res.executionMode, 'fresh_stale_or_empty');
  });

  it('3. forceFreshResearch bypasses 24h reuse, invokes provider, and reports failed honestly when provider fails', async () => {
    const recentAt = new Date(Date.now() - 10 * 60 * 1000);
    await mockDb.researchRun.create({
      data: {
        id: 'run-recent-ok',
        competitorId: 'novastack',
        provider: 'tavily',
        status: 'completed',
        startedAt: recentAt,
        completedAt: recentAt
      }
    });
    await mockDb.competitiveEvent.create({
      data: {
        id: 'evt-prior-1',
        competitorId: 'novastack',
        title: 'Existing Persisted Event',
        normalizedTitle: 'existing persisted event',
        description: 'Prior stored event.',
        category: 'Product',
        evidenceQuality: 'full_page',
        sourceUrl: 'https://novastack.example.com/existing'
      }
    });

    let providerCalls = 0;
    const out = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Force fresh verification',
        analysisScope: 'full',
        forceFreshResearch: true
      },
      {
        provider: {
          name: 'tavily',
          async search() {
            providerCalls += 1;
            return { status: 'provider_error', results: [], error: 'Tavily upstream 502 error' };
          }
        },
        evidenceLlmFn: async () => ({
          ok: true,
          content: JSON.stringify({ assessments: [{ eventId: 'evt-prior-1', rating: 'Strong', ratingRationale: 'Verified' }], contradictions: [], unverifiedFlags: [] })
        }),
        marketLlmFn: async () => ({
          ok: true,
          content: JSON.stringify({ movements: [], trends: [], opportunities: [], threats: [], predictiveSignals: [], strategicFocusShifts: [], limitations: [] })
        }),
        strategyLlmFn: async () => ({
          ok: true,
          content: JSON.stringify({ strengths: [], weaknesses: [], recommendations: [], assumptions: [], limitations: [] })
        }),
        includeGapAnalysis: false
      }
    );

    assert.ok(providerCalls >= 1, 'forceFreshResearch=true must invoke the research provider despite 10m-old run');
    assert.equal(out.agentStatuses.ResearchAgent.status, 'failed', 'Failed force-fresh research must report failed, not partial/completed');
    assert.equal(out.agentStatuses.ResearchAgent.freshResearchAttempted, true);
    assert.equal(out.agentStatuses.ResearchAgent.freshResearchSucceeded, false);
    assert.equal(out.status, 'partial', 'Overall run must be partial when fresh research fails even if prior events are preserved');
  });

  it('4. scales proactive token-headroom wait proportionally instead of blocking StrategyAgent for 58s', () => {
    const coordinator = createGroqRateLimitCoordinator({
      proactiveLowTokenThreshold: 1_200,
      targetHeadroomTokens: 2_400,
      maxProactiveCooldownMs: 25_000
    });
    const key = coordinator.resolveQuotaKey('openai/gpt-oss-120b');

    const state = coordinator.recordResponseHeaders({
      key,
      headers: {
        'x-ratelimit-limit-tokens': '8000',
        'x-ratelimit-remaining-tokens': '200',
        'x-ratelimit-reset-tokens': '57.968s'
      },
      now: 1_000_000
    });

    // Needs 2200 out of 7800 missing tokens -> ~16,350ms, NOT 57,968ms!
    assert.ok(state.remainingCooldownMs >= 15_000 && state.remainingCooldownMs <= 18_000, `Expected proportional ~16s wait, got ${state.remainingCooldownMs}ms`);
    assert.equal(state.lastReason, 'proactive_token_headroom_low');
  });

  it('5. forwards reasoning_effort=low on gpt-oss models and retries cleanly without it if rejected with 400', async () => {
    process.env.GROQ_API_KEY = 'test-groq-reasoning-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    const seenParams = [];

    try {
      client.chat.completions.create = async (params) => {
        seenParams.push({ model: params.model, reasoning_effort: params.reasoning_effort });
        if (seenParams.length === 1) {
          const err = new Error('Unknown parameter: reasoning_effort');
          err.status = 400;
          throw err;
        }
        return {
          model: params.model,
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ ok: true }) } }]
        };
      };

      const res = await llmService.generateCompletion({
        systemPrompt: 'Return JSON',
        userMessage: 'Test',
        reasoningEffort: 'low',
        responseFormat: { type: 'json_object' }
      });

      assert.equal(res.ok, true);
      assert.equal(seenParams.length, 2);
      assert.equal(seenParams[0].reasoning_effort, 'low');
      assert.equal(seenParams[1].reasoning_effort, undefined);
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  it('6. detects and prevents 2026 blog publicationDate vs 2002 historical launch date conflation', async () => {
    // A. Shared audit helper detects Amul Flavour of the Month pattern accurately
    const audit = assessFindingDateProvenance({
      eventDate: '2026-01-14',
      publicationDate: '2026-01-14',
      title: 'Flavour of the Month campaign launched',
      description: 'Amul launched the "Flavour of the Month" campaign in May 2002, featuring limited-time ice-cream varieties.',
      evidenceExcerpt: 'Launched in May 2002, this campaign highlighted limited-time ice cream varieties to spark trial and awareness.'
    });

    assert.equal(audit.hasDateDiscrepancy, true);
    assert.equal(audit.effectiveDateType, 'publication_date_discrepancy');
    assert.equal(audit.effectiveEventDate, null);
    assert.deepEqual(audit.referencedHistoricalYears, [2002]);
    assert.ok(audit.discrepancyReason.includes('2026-01-14') && audit.discrepancyReason.includes('2002'));

    // B. Extraction validator clears falsely copied 2026 eventDate while preserving publicationDate
    const url = 'https://example.com/amul-history';
    const discoveredSourcesByUrl = new Map([[
      url,
      { url, title: 'Amul Marketing History', publishedDate: '2026-01-14', accessStatus: 'fetched' }
    ]]);
    const checked = validateExtractedResearchEvent(
      {
        title: 'Flavour of the Month campaign launched',
        category: 'Marketing',
        description: 'Amul launched the Flavour of the Month campaign in May 2002.',
        eventDate: '2026-01-14',
        publicationDate: '2026-01-14',
        sourceUrl: url,
        evidenceExcerpt: 'Launched in May 2002, this campaign highlighted limited-time ice cream varieties.'
      },
      { competitor: { id: 'amul', name: 'Amul' }, discoveredSourcesByUrl }
    );
    assert.equal(checked.valid, true);
    assert.equal(checked.event.eventDate, null, 'Must not save article publicationDate 2026-01-14 as eventDate when text cites May 2002');
    assert.equal(checked.event.publicationDate, '2026-01-14');

    // C. Existing persisted DB row with conflicting date is surfaced honestly in orchestrator report
    const saved = await mockDb.competitiveEvent.create({
      data: {
        id: 'evt-amul-flavour',
        competitorId: 'novastack',
        title: 'Flavour of the Month campaign launched',
        normalizedTitle: 'flavour of the month campaign launched',
        description: 'Amul launched the "Flavour of the Month" campaign in May 2002.',
        category: 'Marketing',
        eventDate: new Date('2026-01-14T00:00:00.000Z'),
        publicationDate: new Date('2026-01-14T00:00:00.000Z'),
        evidenceQuality: 'full_page',
        evidenceExcerpt: 'Launched in May 2002, this campaign highlighted limited-time ice cream varieties.',
        sourceUrl: url
      }
    });

    const reportOut = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Audit evidence dates',
        analysisScope: 'evidence_only',
        forceFreshResearch: false
      },
      {
        evidenceLlmFn: async () => ({
          ok: true,
          content: JSON.stringify({
            assessments: [{ eventId: saved.id, rating: 'Strong', ratingRationale: 'Verified.' }],
            contradictions: [],
            unverifiedFlags: []
          })
        })
      }
    );

    const obs = reportOut.report.verifiedObservations.find((o) => o.eventId === saved.id);
    assert.ok(obs);
    assert.equal(obs.dateType, 'publication_date_discrepancy');
    assert.equal(obs.eventDate, null);
    assert.equal(obs.publicationDate, '2026-01-14');
    assert.deepEqual(obs.referencedHistoricalYears, [2002]);
    assert.ok(obs.unsupportedClaims.some((c) => c.includes('2002')));
  });
});
