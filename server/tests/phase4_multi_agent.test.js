import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../src/server.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';
import { clearLocalMemoryStore } from '../src/services/hindsightMemoryService.js';
import { eventRepository } from '../src/repositories/eventRepository.js';
import {
  buildAgentExecutionResult,
  validateEvidenceAssessmentOutput,
  validateIntelligenceAnalysisRequest,
  validateStrategyOutput
} from '../src/agents/schemas.js';
import { researchAgent } from '../src/agents/researchAgent.js';
import { evidenceAnalystAgent } from '../src/agents/evidenceAnalystAgent.js';
import { marketIntelligenceAgent } from '../src/agents/marketIntelligenceAgent.js';
import { multiAgentStrategyAgent } from '../src/agents/strategyAgentCoordinator.js';
import { intelligenceOrchestrator } from '../src/agents/intelligenceOrchestrator.js';
import { parseJsonObjectFromText } from '../src/agents/agentExecutionHelper.js';

let server;
let baseUrl;
let mockDb;

async function reqJson(urlPath, options = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { status: res.status, headers: res.headers, body };
}

describe('Phase 4: Multi-Agent Intelligence Architecture Tests', () => {
  const savedEnv = { ...process.env };
  const adminKey = 'phase4-admin-key-test-12345';

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = adminKey;
    delete process.env.GROQ_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    uninstallMockPrisma();
    process.env = savedEnv;
    clearLocalMemoryStore();
  });

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = adminKey;
    delete process.env.GROQ_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;
    clearLocalMemoryStore();
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  it('validates schemas strictly, freezes agent results, and safely handles malformed JSON', () => {
    assert.equal(parseJsonObjectFromText('not json at all'), null);
    assert.deepEqual(parseJsonObjectFromText('Here is JSON:\n```json\n{"ok":true}\n```'), { ok: true });

    const badReq = validateIntelligenceAnalysisRequest(
      { competitorId: 'unknown-co', analysisObjective: 'Assess moves', analysisScope: 'invalid_scope' },
      ['novastack']
    );
    assert.equal(badReq.valid, false);
    assert.equal(badReq.errors.length, 2);

    // Immutability check: downstream agents cannot mutate an earlier validated result
    const envelope = buildAgentExecutionResult({
      agentName: 'EvidenceAnalystAgent',
      status: 'completed',
      competitorId: 'novastack',
      analysisRunId: 'run-1',
      supportingEventIds: ['evt-1'],
      output: { countsByRating: { Strong: 1 } }
    });
    assert.throws(() => {
      envelope.output.countsByRating.Strong = 99;
    }, TypeError);

    // Reject unbacked recommendations lacking real persisted event IDs
    const stratCheck = validateStrategyOutput(
      {
        strengths: [{ point: 'Invented strength', supportingEventIds: ['non-existent-evt'] }],
        weaknesses: [],
        recommendations: [
          {
            title: 'Generic Unbacked Advice',
            action: 'Improve marketing everywhere.',
            rationale: 'General best practice.',
            priority: 'HIGH',
            supportingEventIds: ['non-existent-evt']
          },
          {
            title: 'Backed Enterprise Pricing Counter',
            action: 'Introduce transparent usage tier.',
            rationale: 'Responds to NovaStack Enterprise Tier.',
            priority: 'HIGH',
            supportingEventIds: ['evt-real-1']
          }
        ]
      },
      { validEventIdSet: new Set(['evt-real-1']), validSourceIdSet: new Set() }
    );
    assert.equal(stratCheck.valid, true);
    assert.equal(stratCheck.data.recommendations.length, 1);
    assert.equal(stratCheck.data.recommendations[0].title, 'Backed Enterprise Pricing Counter');
    assert.equal(stratCheck.data.strengths.length, 0);
    assert.ok(stratCheck.data.limitations.some((l) => l.includes('rejected')));
  });

  it('EvidenceAnalystAgent enforces rubric ceilings, detects conflicts, and cannot let LLM inflate snippet_only evidence', async () => {
    const findings = [
      {
        eventId: 'evt-full',
        sourceId: 'src-full',
        sourceUrl: 'https://novastack.io/blog/v2',
        title: 'NovaStack v2 Launch',
        category: 'Product',
        description: 'NovaStack launched v2 multi-region orchestration.',
        evidenceExcerpt: 'NovaStack launched v2 multi-region orchestration.',
        evidenceQuality: 'full_page',
        eventDate: '2026-08-01',
        publicationDate: '2026-08-01',
        dateType: 'event_date'
      },
      {
        eventId: 'evt-snippet',
        sourceId: 'src-snippet',
        sourceUrl: 'https://example.org/snippet',
        title: 'Enterprise Tier Pricing',
        category: 'Pricing',
        description: 'Snippet mentions $40k minimum.',
        evidenceExcerpt: null,
        evidenceQuality: 'snippet_only',
        eventDate: null,
        publicationDate: null,
        dateType: 'unspecified'
      },
      {
        eventId: 'evt-unverified',
        sourceId: null,
        sourceUrl: null,
        title: 'Unverified Rumor',
        category: 'Strategy',
        description: 'Heard unverified claim.',
        evidenceExcerpt: null,
        evidenceQuality: 'unverified',
        eventDate: null,
        publicationDate: null,
        dateType: 'unspecified'
      },
      {
        eventId: 'evt-conflict-a',
        sourceId: 'src-ca',
        sourceUrl: 'https://news1.example/a',
        title: 'NovaStack Acquired CloudMini',
        category: 'M&A',
        description: 'Closed acquisition in July.',
        evidenceExcerpt: 'Closed in July.',
        evidenceQuality: 'full_page',
        eventDate: '2026-07-01',
        publicationDate: '2026-07-02',
        dateType: 'event_date'
      },
      {
        eventId: 'evt-conflict-b',
        sourceId: 'src-cb',
        sourceUrl: 'https://news2.example/b',
        title: 'NovaStack Acquired CloudMini',
        category: 'M&A',
        description: 'Closed acquisition in September.',
        evidenceExcerpt: 'Closed in September.',
        evidenceQuality: 'full_page',
        eventDate: '2026-09-10',
        publicationDate: '2026-09-11',
        dateType: 'event_date'
      }
    ];

    // Mock LLM aggressively tries to upgrade snippet_only and unverified records to "Strong"
    const res = await evidenceAnalystAgent.execute({
      competitor: { id: 'novastack', name: 'NovaStack' },
      findings,
      analysisObjective: 'Audit evidence quality',
      analysisRunId: 'run-evid-test',
      llmFn: async () => ({
        content: JSON.stringify({
          assessments: [
            { eventId: 'evt-full', rating: 'Strong', ratingRationale: 'Verified page.' },
            { eventId: 'evt-snippet', rating: 'Strong', ratingRationale: 'LLM tried inflating snippet!' },
            { eventId: 'evt-unverified', rating: 'Strong', ratingRationale: 'LLM tried inflating unverified!' }
          ],
          contradictions: [],
          unverifiedFlags: []
        }),
        provider: 'MockGroq'
      })
    });

    assert.equal(res.status, 'completed');
    const byId = new Map(res.output.assessments.map((a) => [a.eventId, a]));
    assert.equal(byId.get('evt-full').rating, 'Strong');
    assert.equal(byId.get('evt-snippet').rating, 'Weak', 'snippet_only evidence must never exceed Weak');
    assert.equal(byId.get('evt-unverified').rating, 'Unverified', 'Missing URL evidence must remain Unverified');
    assert.equal(byId.get('evt-conflict-a').rating, 'Conflicting');
    assert.equal(byId.get('evt-conflict-b').rating, 'Conflicting');
    assert.equal(res.output.contradictions.length, 1);
  });

  it('executes full multi-agent orchestrator pipeline end-to-end with mocked provider/LLM and persists run telemetry', async () => {
    const out = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Assess NovaStack enterprise pricing and Azure partnership',
        analysisScope: 'full',
        forceFreshResearch: true
      },
      {
        provider: {
          name: 'mock-search',
          async search() {
            return {
              status: 'ok',
              results: [
                {
                  title: 'NovaStack Azure Co-Sell Launch',
                  url: 'https://novastack.io/blog/azure-cosell',
                  snippet: 'NovaStack announced Azure Marketplace co-sell partnership.',
                  publishedDate: '2026-09-10'
                }
              ]
            };
          }
        },
        fetchFn: async (url) => {
          if (url.endsWith('/robots.txt')) {
            return { finalUrl: url, statusCode: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /' };
          }
          return {
            finalUrl: url,
            statusCode: 200,
            contentType: 'text/html',
            body: '<html><head><title>NovaStack Azure Co-Sell</title></head><body><p>On September 10, 2026, NovaStack launched Microsoft Azure Marketplace co-sell availability.</p></body></html>'
          };
        },
        researchLlmFn: async ({ enableTools }) => {
          assert.equal(enableTools, false);
          return {
            content: JSON.stringify([
              {
                competitorId: 'novastack',
                title: 'NovaStack Launched Azure Co-Sell',
                category: 'Partnership',
                description: 'NovaStack launched Microsoft Azure Marketplace co-sell availability.',
                eventDate: '2026-09-10',
                sourceUrl: 'https://novastack.io/blog/azure-cosell',
                evidenceExcerpt: 'On September 10, 2026, NovaStack launched Microsoft Azure Marketplace co-sell availability.'
              }
            ])
          };
        },
        evidenceLlmFn: async ({ memoryContext, enableTools }) => {
          assert.equal(enableTools, false);
          const id = memoryContext[0].eventId;
          return {
            content: JSON.stringify({
              assessments: [{ eventId: id, rating: 'Strong', ratingRationale: 'Direct full-page primary post.' }],
              contradictions: [],
              unverifiedFlags: []
            })
          };
        },
        marketLlmFn: async ({ memoryContext, enableTools }) => {
          assert.equal(enableTools, false);
          const id = memoryContext[0].eventId;
          const srcId = memoryContext[0].sourceId;
          return {
            content: JSON.stringify({
              trends: [
                {
                  title: 'Cloud Marketplace Channel Expansion',
                  patternType: 'partnership',
                  observationStatus: 'observed_trend',
                  description: 'NovaStack is using hyperscaler marketplaces for enterprise procurement.',
                  supportingEventIds: [id],
                  supportingSourceIds: srcId ? [srcId] : [],
                  historicalComparison: 'First verified Azure marketplace entry.',
                  timeframe: '2026 Q3'
                }
              ],
              opportunities: [
                {
                  title: 'Differentiate on Multi-Cloud Neutrality',
                  rationale: 'Counter NovaStack Azure alignment with multi-cloud procurement options.',
                  supportingEventIds: [id],
                  supportingSourceIds: srcId ? [srcId] : []
                }
              ],
              threats: [
                {
                  title: 'Enterprise Co-Sell Procurement Acceleration',
                  severity: 'HIGH',
                  rationale: 'Azure commit drawdown lowers buyer friction.',
                  supportingEventIds: [id],
                  supportingSourceIds: srcId ? [srcId] : []
                }
              ],
              strategicFocusShifts: ['Enterprise Marketplace Distribution'],
              limitations: []
            })
          };
        },
        strategyLlmFn: async ({ memoryContext, enableTools }) => {
          assert.equal(enableTools, false);
          const id = memoryContext[0].findings[0].eventId;
          const srcId = memoryContext[0].findings[0].sourceId;
          return {
            content: JSON.stringify({
              strengths: [{ point: 'Hyperscaler marketplace channel access via Azure.', supportingEventIds: [id] }],
              weaknesses: [{ point: 'Single-cloud bias around Azure co-sell.', supportingEventIds: [id] }],
              recommendations: [
                {
                  title: 'Publish Multi-Cloud Procurement Comparison',
                  action: 'Equip enterprise AEs with multi-cloud TCO comparison for Azure accounts.',
                  rationale: 'Addresses Azure co-sell bundling directly.',
                  relevance: 'Protects enterprise deals.',
                  priority: 'HIGH',
                  supportingEventIds: [id],
                  supportingSourceIds: srcId ? [srcId] : [],
                  assumptions: ['Buyers evaluate AWS and GCP alongside Azure.'],
                  limitations: ['Pricing terms on Azure Marketplace were not disclosed.']
                }
              ],
              assumptions: ['Co-sell includes Microsoft enterprise commit eligibility.'],
              limitations: []
            })
          };
        }
      }
    );

    assert.equal(out.status, 'completed');
    assert.ok(out.analysisRunId);
    assert.equal(out.agentStatuses.ResearchAgent.status, 'completed');
    assert.equal(out.agentStatuses.EvidenceAnalystAgent.status, 'completed');
    assert.equal(out.agentStatuses.MarketIntelligenceAgent.status, 'completed');
    assert.equal(out.agentStatuses.StrategyAgent.status, 'completed');

    assert.equal(out.report.verifiedObservations.length, 1);
    assert.equal(out.report.verifiedObservations[0].evidenceRating, 'Strong');
    assert.equal(out.report.opportunities.length, 1);
    assert.equal(out.report.threats.length, 1);
    assert.equal(out.report.strategicRecommendations.length, 1);
  });

  it('handles agent timeout/partial failure without erasing prior agents and isolates Hindsight across competitors', async () => {
    const savedEvt = await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: 'novastack',
        title: 'NovaStack Zero-Downtime Upgrade',
        description: 'Added live upgrade support.',
        category: 'Feature',
        eventDate: '2026-08-18',
        evidenceQuality: 'full_page'
      },
      sourceData: {
        url: 'https://novastack.io/upgrade',
        accessStatus: 'fetched',
        evidenceQuality: 'full_page'
      }
    });

    process.env.HINDSIGHT_API_KEY = 'fake-hindsight-test-key';
    const mockHindsight = {
      async queryMemory() {
        // Return mixed competitor memories + test strict isolation filtering
        return [
          { id: 'mem-1', competitorId: 'novastack', title: 'Historical NovaStack Signal' },
          { id: 'mem-leak', competitorId: 'cloudforge', title: 'UNRELATED CLOUDFORGE SECRET SIGNAL' }
        ];
      }
    };

    const res = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Evaluate reliability roadmap',
        analysisScope: 'full',
        forceFreshResearch: false
      },
      {
        hindsightService: mockHindsight,
        agentTimeoutMs: 60,
        agentMaxRetries: 0,
        evidenceLlmFn: async () => ({
          content: JSON.stringify({
            assessments: [{ eventId: savedEvt.id, rating: 'Strong', ratingRationale: 'Verified.' }],
            contradictions: [],
            unverifiedFlags: []
          })
        }),
        marketLlmFn: async ({ memoryContext }) => {
          // Verify zero cross-competitor leakage reached MarketIntelligenceAgent
          assert.equal(
            JSON.stringify(memoryContext).includes('UNRELATED CLOUDFORGE SECRET SIGNAL'),
            false,
            'Cross-competitor memory leak must be filtered out before reaching MarketIntelligenceAgent'
          );
          return {
            content: JSON.stringify({
              trends: [
                {
                  title: 'Zero-Downtime Platform Focus',
                  patternType: 'product',
                  observationStatus: 'observed_trend',
                  description: 'Focus on zero-downtime cluster upgrades.',
                  supportingEventIds: [savedEvt.id],
                  supportingSourceIds: savedEvt.sourceId ? [savedEvt.sourceId] : []
                }
              ],
              opportunities: [],
              threats: [],
              strategicFocusShifts: []
            })
          };
        },
        strategyLlmFn: async () => {
          // Simulate timeout beyond agentTimeoutMs
          await new Promise((r) => setTimeout(r, 200));
          return { content: '{}' };
        }
      }
    );

    assert.equal(res.status, 'partial');
    assert.equal(res.agentStatuses.EvidenceAnalystAgent.status, 'completed');
    assert.equal(res.agentStatuses.MarketIntelligenceAgent.status, 'completed');
    assert.equal(res.agentStatuses.StrategyAgent.status, 'timed_out');
    assert.equal(res.report.verifiedObservations.length, 1);
    assert.equal(res.report.marketTrends.length, 1);
    assert.equal(res.report.strategicRecommendations.length, 0);
    assert.equal(res.report.hindsightContext.retrievedCount, 1);

    // Also verify Hindsight failure returns unavailable warning cleanly
    const resOutage = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Quick evidence check',
        analysisScope: 'evidence_only',
        forceFreshResearch: false
      },
      {
        hindsightService: {
          async queryMemory() {
            throw new Error('Hindsight service down');
          }
        }
      }
    );
    assert.equal(resOutage.report.hindsightContext.status, 'unavailable');
    assert.ok(resOutage.warnings.some((w) => w.includes('Hindsight contextual memory unavailable')));
  });

  it('enforces authentication, CSRF protection, validation, rate limiting, and GET persistence on /api/intelligence routes', async () => {
    // 1. Unauthenticated POST must be rejected (401)
    const noAuth = await reqJson('/api/intelligence/analyze', {
      method: 'POST',
      body: JSON.stringify({ competitorId: 'novastack', analysisObjective: 'Assess pricing' })
    });
    assert.equal(noAuth.status, 401);

    // 2. Cookie session without CSRF must be rejected (403)
    const loginRes = await reqJson('/api/auth/session', {
      method: 'POST',
      body: JSON.stringify({ apiKey: adminKey })
    });
    assert.equal(loginRes.status, 200);
    const cookieHeader = loginRes.headers.get('set-cookie').split(';')[0];
    const csrfToken = loginRes.body.csrfToken;

    const noCsrf = await reqJson('/api/intelligence/analyze', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ competitorId: 'novastack', analysisObjective: 'Assess pricing' })
    });
    assert.equal(noCsrf.status, 403);

    // 3. Invalid payload returns 400; unknown competitor returns 404
    const badScope = await reqJson('/api/intelligence/analyze', {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'x-csrf-token': csrfToken },
      body: JSON.stringify({ competitorId: 'novastack', analysisObjective: 'Assess pricing', analysisScope: 'bogus' })
    });
    assert.equal(badScope.status, 400);

    const unknownComp = await reqJson('/api/intelligence/analyze', {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'x-csrf-token': csrfToken },
      body: JSON.stringify({ competitorId: 'does-not-exist', analysisObjective: 'Assess pricing' })
    });
    assert.equal(unknownComp.status, 404);

    // 4. Valid authenticated multi-agent execution succeeds and persists retrievable run & executions
    const analyzeRes = await reqJson('/api/intelligence/analyze', {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'x-csrf-token': csrfToken },
      body: JSON.stringify({
        competitorId: 'novastack',
        analysisObjective: 'Evaluate existing evidence',
        analysisScope: 'evidence_only'
      })
    });
    assert.equal(analyzeRes.status, 200);
    const runId = analyzeRes.body.data.analysisRunId;
    assert.ok(runId);

    const listRuns = await reqJson('/api/intelligence/competitors/novastack/runs');
    assert.equal(listRuns.status, 200);
    assert.equal(listRuns.body.count, 1);
    assert.equal(listRuns.body.data[0].id, runId);

    const getRun = await reqJson(`/api/intelligence/runs/${runId}`);
    assert.equal(getRun.status, 200);
    assert.equal(getRun.body.data.id, runId);
    assert.equal(getRun.body.data.agentExecutions.length, 4);

    // 5. Rate limiter enforcement check
    process.env.DISABLE_RATE_LIMIT = 'false';
    let saw429 = false;
    for (let i = 0; i < 15; i += 1) {
      const r = await reqJson('/api/intelligence/analyze', {
        method: 'POST',
        headers: { 'x-api-key': adminKey },
        body: JSON.stringify({
          competitorId: 'novastack',
          analysisObjective: 'Rate limit probe',
          analysisScope: 'quick'
        })
      });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, 'POST /api/intelligence/analyze must enforce intelligenceRateLimiter');
  });
});
