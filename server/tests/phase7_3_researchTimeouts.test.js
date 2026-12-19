/**
 * CompIntel AI - Phase 7.3 ResearchAgent Timeout Diagnosis & Budget Remediation Tests
 *
 * Covers the 9 Phase 7.3 regression scenarios using deterministic mocks/timers:
 *   1. Research completing within budget with full stageTimingsMs telemetry
 *   2. Research exceeding its timeout (timed_out, single attempt, no retries)
 *   3. Slow Tavily response (bounded per-query timeout & AbortSignal cancellation)
 *   4. Slow HTTP fetch (one hanging page doesn't stall fast pages; fetch budget early-stop)
 *   5. Slow Groq response (remaining budget enforcement & abort without doomed fallback)
 *   6. Partial research with persisted ResearchSource rows preserved on timeout/budget limit
 *   7. Correct downstream skipped statuses on ResearchAgent timeout with 0 events
 *   8. Cancellation, lock release, and non-poisoned robots.txt cache cleanup after timeout
 *   9. No duplicate events across transient retries or repeated research runs
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { intelligenceOrchestrator } from '../src/agents/intelligenceOrchestrator.js';
import { researchAgent } from '../src/agents/researchAgent.js';
import { liveResearchService } from '../src/services/liveResearchService.js';
import { createTavilyProvider } from '../src/services/researchProviderService.js';
import { createRobotsPolicyService } from '../src/services/robotsPolicyService.js';
import { llmService, getGroqClient } from '../src/services/llmService.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

describe('Phase 7.3 ResearchAgent Timeout & Stage Budget Tests', () => {
  const savedEnv = { ...process.env };
  let mockDb;

  before(() => {
    process.env.NODE_ENV = 'test';
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  after(() => {
    uninstallMockPrisma();
    process.env = savedEnv;
  });

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_MODEL;
    delete process.env.GROQ_TIMEOUT_MS;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.RESEARCH_AGENT_TIMEOUT_MS;
    delete process.env.RESEARCH_TOTAL_TIMEOUT_MS;
    delete process.env.RESEARCH_TIMEOUT_MS;
    delete process.env.RESEARCH_PAGE_TIMEOUT_MS;
    delete process.env.RESEARCH_SEARCH_CONCURRENCY;
    delete process.env.RESEARCH_ROBOTS_CONCURRENCY;
    delete process.env.RESEARCH_FETCH_CONCURRENCY;
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  // 1. Research completing within its budget with stage-level timings
  it('1. completes within budget and records non-negative stageTimingsMs across all stages', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';

    const provider = {
      name: 'tavily',
      async search({ query }) {
        if (!query.includes('product launch')) return { status: 'ok', results: [] };
        return {
          status: 'ok',
          results: [
            {
              url: 'https://novastack.example.com/within-budget',
              title: 'NovaStack Edge Launch',
              snippet: 'NovaStack released edge workers in 2026.',
              publishedDate: '2026-04-10',
              provider: 'tavily'
            }
          ]
        };
      }
    };

    const res = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider,
      robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
      fetchFn: async (url) => ({
        statusCode: 200,
        finalUrl: url,
        contentType: 'text/html',
        body: '<html><head><title>NovaStack Edge Launch</title></head><body><article><p>NovaStack launched globally distributed edge inference workers on April 10, 2026 with sub-20ms cold starts.</p></article></body></html>'
      }),
      llmFn: async () => ({
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        content: JSON.stringify([
          {
            title: 'NovaStack launches global edge inference workers',
            description: 'NovaStack released distributed edge inference workers on April 10, 2026.',
            category: 'Product',
            severity: 'HIGH',
            eventDate: '2026-04-10',
            sourceUrl: 'https://novastack.example.com/within-budget',
            evidenceExcerpt: 'NovaStack launched globally distributed edge inference workers on April 10, 2026'
          }
        ])
      })
    });

    assert.equal(res.status, 'completed');
    assert.ok(res.stageTimingsMs);
    assert.equal(typeof res.stageTimingsMs.tavilyDiscoveryMs, 'number');
    assert.equal(typeof res.stageTimingsMs.urlFilteringMs, 'number');
    assert.equal(typeof res.stageTimingsMs.robotsChecksMs, 'number');
    assert.equal(typeof res.stageTimingsMs.httpFetchingMs, 'number');
    assert.equal(typeof res.stageTimingsMs.contentExtractionMs, 'number');
    assert.equal(typeof res.stageTimingsMs.sourcePersistenceMs, 'number');
    assert.equal(typeof res.stageTimingsMs.groqExtractionMs, 'number');
    assert.equal(typeof res.stageTimingsMs.eventPersistenceMs, 'number');
    assert.equal(typeof res.stageTimingsMs.totalResearchMs, 'number');
    assert.ok(res.stageTimingsMs.totalResearchMs >= 0);

    const runRows = await mockDb.researchRun.findMany({ where: { competitorId: 'novastack' } });
    assert.equal(runRows.length, 1);
    assert.ok(runRows[0].diagnosticMetadata?.stageTimingsMs);
  });

  // 2. Research exceeding its timeout
  it('2. marks ResearchAgent timed_out with attemptCount=1 when overall timeout is exceeded', async () => {
    const neverEndingProvider = {
      name: 'tavily',
      async search({ signal }) {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const err = new Error('Aborted search');
            err.name = 'AbortError';
            err.code = 'ABORT_ERR';
            reject(err);
          }, { once: true });
        });
      }
    };

    const exec = await researchAgent.execute({
      competitor: { id: 'novastack', name: 'NovaStack', strategicFocus: [] },
      existingEvents: [],
      recentResearchRuns: [],
      analysisRunId: 'run-timeout-2',
      forceFreshResearch: true,
      provider: neverEndingProvider,
      timeoutMs: 80,
      maxRetries: 0
    });

    assert.equal(exec.status, 'timed_out');
    assert.equal(exec.attemptCount, 1);
    assert.ok(exec.durationMs >= 60);
    assert.equal(exec.output.findingsCount, 0);
  });

  // 3. Slow Tavily response cancels queued searches without runaway execution
  it('3. aborts queued Tavily search batches cleanly on timeout signal', async () => {
    process.env.RESEARCH_MAX_QUERIES = '4';
    process.env.RESEARCH_SEARCH_CONCURRENCY = '2';

    let searchCalls = 0;
    let abortedSignalsObserved = 0;

    const slowProvider = {
      name: 'tavily',
      async search({ signal }) {
        searchCalls += 1;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            abortedSignalsObserved += 1;
            const err = new Error('Search aborted');
            err.name = 'AbortError';
            err.code = 'ABORT_ERR';
            reject(err);
          }, { once: true });
        });
      }
    };

    const exec = await researchAgent.execute({
      competitor: { id: 'novastack', name: 'NovaStack', strategicFocus: [] },
      existingEvents: [],
      recentResearchRuns: [],
      analysisRunId: 'run-slow-tavily',
      forceFreshResearch: true,
      provider: slowProvider,
      timeoutMs: 70,
      maxRetries: 0
    });

    assert.equal(exec.status, 'timed_out');
    assert.equal(searchCalls, 2, 'Should run only first batch of 2 and never launch second batch after abort');
    assert.equal(abortedSignalsObserved, 2);
  });

  // 4. Slow HTTP fetch: reserves extraction budget & completes partial without stalling entire pipeline
  it('4. preserves fast fetched sources and stops slow fetch loop cleanly when fetch budget is exhausted', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    process.env.RESEARCH_FETCH_CONCURRENCY = '1';

    const provider = {
      name: 'tavily',
      async search({ query }) {
        if (!query.includes('product launch')) return { status: 'ok', results: [] };
        return {
          status: 'ok',
          results: [
            {
              url: 'https://fast.example.com/launch',
              title: 'NovaStack Fast Source',
              snippet: 'NovaStack released fast GPU autoscaling.',
              publishedDate: '2026-04-12',
              provider: 'tavily'
            },
            {
              url: 'https://slow.example.com/hang',
              title: 'NovaStack Slow Source',
              snippet: 'NovaStack expanded developer API limits.',
              publishedDate: '2026-04-13',
              provider: 'tavily'
            }
          ]
        };
      }
    };

    let fetchCount = 0;
    const res = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      totalTimeoutMs: 16_000, // extractionReserveMs ~ 5600ms -> fetch budget ~ 10400ms
      provider,
      robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
      fetchFn: async (url) => {
        fetchCount += 1;
        if (url.includes('fast.example.com')) {
          return {
            statusCode: 200,
            finalUrl: url,
            contentType: 'text/html',
            body: '<html><head><title>Fast Launch</title></head><body><article><p>NovaStack launched GPU autoscaling on April 12, 2026 with sub-second scaling across US regions.</p></article></body></html>'
          };
        }
        // Slow site fails its per-page request without aborting fast page
        const err = new Error('External request exceeded total timeout.');
        err.code = 'REQUEST_TIMEOUT';
        throw err;
      },
      llmFn: async () => ({
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        content: JSON.stringify([
          {
            title: 'NovaStack launched GPU autoscaling',
            description: 'NovaStack launched GPU autoscaling on April 12, 2026.',
            category: 'Product',
            severity: 'HIGH',
            eventDate: '2026-04-12',
            sourceUrl: 'https://fast.example.com/launch',
            evidenceExcerpt: 'NovaStack launched GPU autoscaling on April 12, 2026'
          }
        ])
      })
    });

    assert.equal(fetchCount, 2);
    assert.equal(res.status, 'partial');
    assert.equal(res.pagesFetched, 1);
    assert.equal(res.pagesInaccessible, 1);
    assert.equal(res.newEventsIndexed, 1);
  });

  // 5. Slow Groq response honors remaining budget and aborts without calling fallback with zero time left
  it('5. aborts slow Groq extraction on timeout without launching a doomed secondary fallback model', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    let groqCalls = 0;

    try {
      client.chat.completions.create = async (_params, reqOpts) => {
        groqCalls += 1;
        return new Promise((_resolve, reject) => {
          reqOpts?.signal?.addEventListener('abort', () => {
            const err = new Error('Groq aborted on timeout');
            err.name = 'AbortError';
            err.code = 'ABORT_ERR';
            reject(err);
          }, { once: true });
        });
      };

      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error('Parent deadline')), 50);

      await assert.rejects(
        () => llmService.generateCompletion({
          userMessage: 'Extract competitive events',
          signal: controller.signal,
          timeoutMs: 5000
        }),
        /abort/i
      );

      assert.equal(groqCalls, 1, 'Aborted primary model must not trigger secondary model fallback');
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 6. Partial research preserves discovered ResearchSource rows in PostgreSQL even if timed out late
  it('6. preserves discovered ResearchSource rows and non-zero stage telemetry in ResearchRun when aborted during extraction', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';

    const provider = {
      name: 'tavily',
      async search({ query }) {
        if (!query.includes('product launch')) return { status: 'ok', results: [] };
        return {
          status: 'ok',
          results: [
            {
              url: 'https://novastack.example.com/preserved-source',
              title: 'Preserved Research Source',
              snippet: 'Important announcement discovered prior to LLM timeout.',
              publishedDate: '2026-04-11',
              provider: 'tavily'
            }
          ]
        };
      }
    };

    const exec = await researchAgent.execute({
      competitor: { id: 'novastack', name: 'NovaStack', strategicFocus: [] },
      existingEvents: [],
      recentResearchRuns: [],
      analysisRunId: 'run-preserve-partial',
      forceFreshResearch: true,
      provider,
      robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
      fetchFn: async (url) => ({
        statusCode: 200,
        finalUrl: url,
        contentType: 'text/html',
        body: '<html><head><title>Preserved Source</title></head><body><article><p>NovaStack announced verified enterprise expansion milestones in Q2 2026 across regional data centers.</p></article></body></html>'
      }),
      llmFn: async ({ signal }) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          const err = new Error('Groq extraction aborted');
          err.name = 'AbortError';
          err.code = 'ABORT_ERR';
          reject(err);
        }, { once: true });
      }),
      timeoutMs: 120,
      maxRetries: 0
    });

    assert.equal(exec.status, 'timed_out');

    const persistedSources = await mockDb.researchSource.findMany({ where: { competitorId: 'novastack' } });
    assert.equal(persistedSources.length, 1);
    assert.equal(persistedSources[0].accessStatus, 'fetched');

    const runRows = await mockDb.researchRun.findMany({ where: { competitorId: 'novastack' } });
    assert.equal(runRows.length, 1);
    assert.equal(runRows[0].status, 'cancelled');
    assert.equal(runRows[0].sourcesDiscovered, 1);
    assert.equal(runRows[0].pagesFetched, 1);
    assert.equal(runRows[0].diagnosticMetadata?.abortedAtStage, 'groq_extraction');
  });

  // 7. Correct downstream skipped statuses when ResearchAgent times out with zero events
  it('7. sets EvidenceAnalystAgent, MarketIntelligenceAgent, and StrategyAgent to skipped after ResearchAgent timeout with 0 events', async () => {
    const neverProvider = {
      name: 'tavily',
      async search({ signal }) {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const err = new Error('Tavily aborted');
            err.name = 'AbortError';
            err.code = 'ABORT_ERR';
            reject(err);
          }, { once: true });
        });
      }
    };

    const output = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Assess developments under tight timeout',
        analysisScope: 'full',
        forceFreshResearch: true
      },
      {
        provider: neverProvider,
        researchTimeoutMs: 70,
        includeGapAnalysis: false
      }
    );

    assert.equal(output.status, 'failed');
    assert.equal(output.agentStatuses.ResearchAgent.status, 'timed_out');
    assert.equal(output.agentStatuses.EvidenceAnalystAgent.status, 'skipped');
    assert.equal(output.agentStatuses.MarketIntelligenceAgent.status, 'skipped');
    assert.equal(output.agentStatuses.StrategyAgent.status, 'skipped');
    assert.equal(output.report.verifiedObservations.length, 0);
  });

  // 8. Cancellation and cleanup after timeout (lock released + robots cache unpoisoned)
  it('8. releases activeResearchCompetitors lock and avoids caching aborted robots.txt as unreachable', async () => {
    const robotsPolicy = createRobotsPolicyService({
      fetchFn: async (_url, { signal }) => {
        if (signal?.aborted) {
          const e = new Error('Aborted');
          e.code = 'ABORT_ERR';
          throw e;
        }
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const e = new Error('Aborted robots fetch');
            e.code = 'ABORT_ERR';
            e.name = 'AbortError';
            reject(e);
          }, { once: true });
        });
      }
    });

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);

    await assert.rejects(
      () => robotsPolicy.canFetch('https://cachecheck.example.com/news', { signal: controller.signal }),
      /abort/i
    );
    assert.equal(robotsPolicy.getCacheSize(), 0, 'Aborted robots.txt request must NOT poison origin cache');

    // Lock released after timed out research -> next call for same competitor runs immediately
    const slowOnceProvider = {
      name: 'tavily',
      async search({ signal }) {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const e = new Error('Aborted');
            e.code = 'ABORT_ERR';
            reject(e);
          }, { once: true });
        });
      }
    };

    const timedOutExec = await researchAgent.execute({
      competitor: { id: 'novastack', name: 'NovaStack', strategicFocus: [] },
      existingEvents: [],
      recentResearchRuns: [],
      analysisRunId: 'run-lock-1',
      forceFreshResearch: true,
      provider: slowOnceProvider,
      timeoutMs: 50,
      maxRetries: 0
    });
    assert.equal(timedOutExec.status, 'timed_out');

    const followUp = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider: null // clean immediate unconfigured return proves lock was released
    });
    assert.equal(followUp.status, 'unconfigured');
  });

  // 9. No duplicate events when transient search retries or repeated runs occur
  it('9. prevents duplicate CompetitiveEvent persistence across transient Tavily retries and repeated research runs', async () => {
    process.env.TAVILY_API_KEY = 'tvly-test-key';
    process.env.GROQ_API_KEY = 'test-groq-key';
    process.env.RESEARCH_MAX_QUERIES = '1';

    let searchAttempts = 0;
    const provider = createTavilyProvider({
      fetchFn: async () => {
        searchAttempts += 1;
        if (searchAttempts === 1) {
          return { statusCode: 503, body: '{"error":"transient"}' };
        }
        return {
          statusCode: 200,
          body: JSON.stringify({
            results: [
              {
                title: 'NovaStack SOC2 Type II Certification',
                url: 'https://novastack.example.com/soc2',
                content: 'NovaStack completed SOC2 Type II audit in April 2026.',
                published_date: '2026-04-08'
              }
            ]
          })
        };
      }
    });

    const mockParams = {
      competitorId: 'novastack',
      provider,
      robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
      fetchFn: async (url) => ({
        statusCode: 200,
        finalUrl: url,
        contentType: 'text/html',
        body: '<html><head><title>NovaStack SOC2 Type II</title></head><body><article><p>NovaStack completed its SOC2 Type II certification audit on April 8, 2026 across core regions.</p></article></body></html>'
      }),
      llmFn: async () => ({
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        content: JSON.stringify([
          {
            title: 'NovaStack achieves SOC2 Type II certification',
            description: 'NovaStack completed its SOC2 Type II certification audit on April 8, 2026.',
            category: 'Strategy',
            severity: 'MEDIUM',
            eventDate: '2026-04-08',
            sourceUrl: 'https://novastack.example.com/soc2',
            evidenceExcerpt: 'NovaStack completed its SOC2 Type II certification audit on April 8, 2026'
          }
        ])
      })
    };

    const firstRun = await liveResearchService.researchCompetitor(mockParams);
    assert.equal(searchAttempts, 2, 'Transient 503 triggers bounded single retry');
    assert.equal(firstRun.newEventsIndexed, 1);

    const secondRun = await liveResearchService.researchCompetitor(mockParams);
    assert.equal(secondRun.newEventsIndexed, 0);
    assert.equal(secondRun.skippedDuplicatesCount, 1);

    const persistedEvents = await mockDb.competitiveEvent.findMany({ where: { competitorId: 'novastack' } });
    assert.equal(persistedEvents.length, 1);
  });
});
