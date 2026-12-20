/**
 * CompIntel AI - Phase 8 Multi-Agent Rate Limit Orchestration Regression Tests
 *
 * Covers:
 *  1. HTTP 429 with Retry-After respected without premature retries
 *  2. Shared cooldown between agents (429 / low token headroom paces or prevents retry storms)
 *  3. StrategyAgent recovery after shared cooldown + retry
 *  4. Maximum retry exhaustion (bounded attempts & accurate telemetry)
 *  5. Provider 5xx recovery and timeout/abort non-retry handling
 *  6. Successful end-to-end completion after retry across multi-agent pipeline
 *  7. Accurate `partial` run status and honest non-LLM fallback summary when StrategyAgent recovery fails
 *  8. Zero cross-competitor evidence leakage across agents, retries, and fallback summaries
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  createGroqRateLimitCoordinator,
  resetSharedGroqRateLimitCoordinator
} from '../src/services/groqRateLimitCoordinator.js';
import { getGroqClient } from '../src/services/llmService.js';
import { executeAgentTaskWithRetry } from '../src/agents/agentExecutionHelper.js';
import { marketIntelligenceAgent } from '../src/agents/marketIntelligenceAgent.js';
import { multiAgentStrategyAgent } from '../src/agents/strategyAgentCoordinator.js';
import { intelligenceOrchestrator } from '../src/agents/intelligenceOrchestrator.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

describe('Phase 8 Multi-Agent Rate Limit Orchestration Tests', () => {
  const savedEnv = { ...process.env };
  let mockDb;

  const novaFindings = [
    {
      eventId: 'evt-p8-nova-1',
      sourceId: 'src-p8-nova-1',
      competitorId: 'novastack',
      title: 'NovaStack introduces usage-based edge GPU billing',
      category: 'Pricing',
      description: 'NovaStack rolled out per-second edge GPU billing for enterprise AI workloads.',
      evidenceExcerpt: 'NovaStack rolled out per-second edge GPU billing for enterprise AI workloads.',
      eventDate: '2026-05-01',
      publicationDate: '2026-05-01',
      evidenceQuality: 'full_page',
      sourceUrl: 'https://novastack.example.com/edge-gpu-billing'
    },
    {
      eventId: 'evt-p8-nova-2',
      sourceId: 'src-p8-nova-2',
      competitorId: 'novastack',
      title: 'NovaStack expands APAC inference regions',
      category: 'Expansion',
      description: 'NovaStack opened Tokyo and Singapore GPU regions in May 2026.',
      evidenceExcerpt: 'NovaStack opened Tokyo and Singapore GPU regions in May 2026.',
      eventDate: '2026-05-08',
      publicationDate: '2026-05-08',
      evidenceQuality: 'snippet_only',
      sourceUrl: 'https://novastack.example.com/apac-expansion'
    }
  ];

  const novaEvidence = {
    totalExamined: 2,
    countsByRating: { Strong: 1, Moderate: 0, Weak: 1, Conflicting: 0, Unverified: 0 },
    assessments: [
      { eventId: 'evt-p8-nova-1', rating: 'Strong', ratingRationale: 'Full-page verified.', unsupportedClaims: [] },
      { eventId: 'evt-p8-nova-2', rating: 'Weak', ratingRationale: 'Snippet-only source.', unsupportedClaims: ['Full page not fetched'] }
    ],
    contradictions: [],
    duplicatesDetected: [],
    unverifiedFlags: []
  };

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
    delete process.env.GROQ_MIN_PACING_MS;
    delete process.env.AGENT_TASK_TIMEOUT_MS;
    delete process.env.AGENT_MAX_RETRIES;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  it('1. respects HTTP 429 Retry-After duration before retrying and records wait telemetry', async () => {
    process.env.GROQ_API_KEY = 'test-groq-p8-key';
    const coordinator = createGroqRateLimitCoordinator();
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    const callTimes = [];

    try {
      client.chat.completions.create = async () => {
        callTimes.push(Date.now());
        if (callTimes.length === 1) {
          const err = new Error('Rate limit reached for TPM. Please try again in 180ms.');
          err.status = 429;
          err.headers = { 'retry-after': '0.18' };
          throw err;
        }
        return {
          model: 'openai/gpt-oss-120b',
          usage: { prompt_tokens: 400, completion_tokens: 200, total_tokens: 600 },
          choices: [{
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                strengths: [{ point: 'Per-second edge GPU billing', supportingEventIds: ['evt-p8-nova-1'] }],
                weaknesses: [],
                recommendations: [{
                  title: 'Launch committed usage tiers',
                  category: 'Pricing strategy',
                  businessObjective: 'Counter per-second edge billing',
                  description: 'Introduce flexible committed GPU tiers.',
                  action: 'Publish flexible committed tier calculator.',
                  rationale: 'Responds to NovaStack per-second billing.',
                  priority: 'HIGH',
                  complexity: 'Medium',
                  nextSteps: ['Publish pricing calculator'],
                  supportingEventIds: ['evt-p8-nova-1'],
                  supportingSourceIds: ['src-p8-nova-1']
                }],
                assumptions: [],
                limitations: []
              })
            }
          }]
        };
      };

      const res = await multiAgentStrategyAgent.execute({
        competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud' },
        findings: novaFindings,
        evidenceAssessment: novaEvidence,
        marketIntelligence: null,
        analysisObjective: 'Counter pricing move',
        analysisRunId: 'run-p8-429-retry-after',
        timeoutMs: 5_000,
        maxRetries: 2,
        rateLimitCoordinator: coordinator
      });

      assert.equal(res.status, 'completed');
      assert.equal(res.attemptCount, 2);
      assert.equal(res.retryCount, 1);
      assert.equal(res.retried, true);
      assert.equal(res.fallbackUsed, false);
      assert.equal(callTimes.length, 2);
      assert.ok(callTimes[1] - callTimes[0] >= 150, `Expected >=150ms wait, got ${callTimes[1] - callTimes[0]}ms`);
      assert.equal(res.providerDiagnostics.requestedRetryDelayMs, 180);
      assert.ok(res.providerDiagnostics.waitDurationMs >= 150);
      assert.equal(res.providerDiagnostics.recoveredAfterRetry, true);
      assert.equal(res.providerDiagnostics.lastErrorHttpStatus, 429);
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  it('2. shares rate-limit cooldown across agents and blocks immediate retry storms when budget cannot fit cooldown', async () => {
    process.env.GROQ_API_KEY = 'test-groq-p8-key';
    const coordinator = createGroqRateLimitCoordinator();
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    let groqCalls = 0;

    try {
      // Simulate MarketIntelligenceAgent hitting 429 with 10s reset
      client.chat.completions.create = async () => {
        groqCalls += 1;
        const err = new Error('Rate limit reached for model `openai/gpt-oss-120b` on TPM. Please try again in 10s.');
        err.status = 429;
        err.headers = { 'x-ratelimit-reset-tokens': '10s' };
        throw err;
      };

      const marketRes = await marketIntelligenceAgent.execute({
        competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud', strategicFocus: [] },
        findings: novaFindings,
        evidenceAssessment: novaEvidence,
        analysisObjective: 'Track market moves',
        analysisRunId: 'run-p8-shared-cooldown',
        timeoutMs: 2_000,
        maxRetries: 1,
        rateLimitCoordinator: coordinator
      });

      assert.equal(marketRes.status, 'failed');
      assert.equal(groqCalls, 1);

      // Immediately launch StrategyAgent with 2.5s budget (< 10s active shared cooldown).
      // Coordinator must skip dispatch without slamming Groq with another doomed 429!
      const strategyRes = await multiAgentStrategyAgent.execute({
        competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud' },
        findings: novaFindings,
        evidenceAssessment: novaEvidence,
        marketIntelligence: null,
        analysisObjective: 'Recommend counter-strategy',
        analysisRunId: 'run-p8-shared-cooldown',
        timeoutMs: 2_500,
        maxRetries: 2,
        rateLimitCoordinator: coordinator
      });

      assert.equal(groqCalls, 1, 'StrategyAgent must NOT hit Groq while shared 10s cooldown exceeds its budget');
      assert.equal(strategyRes.status, 'failed');
      assert.equal(strategyRes.fallbackUsed, true);
      assert.equal(strategyRes.providerDiagnostics.httpStatus, 429);
      assert.equal(strategyRes.providerDiagnostics.retryStoppedReason, 'cooldown_exceeds_remaining_budget');
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  it('3. StrategyAgent waits out active shared cooldown from MarketIntelligenceAgent and succeeds cleanly', async () => {
    process.env.GROQ_API_KEY = 'test-groq-p8-key';
    const coordinator = createGroqRateLimitCoordinator();
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;

    try {
      // Proactive header simulation: MarketIntelligenceAgent succeeds on HTTP 200 but returns low token headroom
      coordinator.recordResponseHeaders({
        key: coordinator.resolveQuotaKey('openai/gpt-oss-120b'),
        headers: {
          'x-ratelimit-remaining-tokens': '250',
          'x-ratelimit-reset-tokens': '160ms'
        }
      });

      let strategyPayloadSeen = null;
      client.chat.completions.create = async (params) => {
        strategyPayloadSeen = params.messages[1].content;
        return {
          model: 'openai/gpt-oss-120b',
          usage: { prompt_tokens: 350, completion_tokens: 180, total_tokens: 530 },
          choices: [{
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                strengths: [],
                weaknesses: [{ point: 'APAC rollout relies on snippet evidence', supportingEventIds: ['evt-p8-nova-2'] }],
                recommendations: [{
                  title: 'Highlight APAC compliance footprint',
                  category: 'Competitive differentiation',
                  businessObjective: 'Protect regional enterprise accounts',
                  description: 'Differentiate on verified regional SLAs.',
                  action: 'Send APAC compliance brief to prospects.',
                  rationale: 'Addresses NovaStack Tokyo/Singapore expansion.',
                  priority: 'MEDIUM',
                  complexity: 'Low',
                  nextSteps: ['Distribute APAC brief'],
                  supportingEventIds: ['evt-p8-nova-2'],
                  supportingSourceIds: ['src-p8-nova-2']
                }],
                assumptions: [],
                limitations: []
              })
            }
          }]
        };
      };

      const start = Date.now();
      const strategyRes = await multiAgentStrategyAgent.execute({
        competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud' },
        findings: novaFindings,
        evidenceAssessment: novaEvidence,
        marketIntelligence: {
          movements: [{
            category: 'Expansion',
            newState: 'Opened APAC regions',
            previousState: 'Insufficient baseline',
            strategicSignificance: 'High',
            whyItMatters: 'Expands APAC reach.',
            occurrenceDate: '2026-05-08',
            supportingEventIds: ['evt-p8-nova-2'],
            supportingSourceIds: ['src-p8-nova-2']
          }],
          trends: [],
          opportunities: [],
          threats: []
        },
        analysisObjective: 'Respond to APAC expansion',
        analysisRunId: 'run-p8-strategy-recover-cooldown',
        timeoutMs: 5_000,
        maxRetries: 2,
        rateLimitCoordinator: coordinator
      });
      const elapsed = Date.now() - start;

      assert.equal(strategyRes.status, 'completed');
      assert.equal(strategyRes.attemptCount, 1);
      assert.ok(elapsed >= 130, `Expected pre-dispatch wait for proactive 160ms cooldown, got ${elapsed}ms`);
      assert.ok(strategyRes.providerDiagnostics.waitDurationMs >= 130);
      // Verify Phase C token compaction: evt-p8-nova-2 is already referenced in movements so redundant description isn't duplicated
      assert.ok(strategyPayloadSeen && !strategyPayloadSeen.includes('NovaStack opened Tokyo and Singapore GPU regions in May 2026.'));
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  it('4. enforces bounded maximum retry exhaustion and records exact retryCount and attemptHistory', async () => {
    let calls = 0;
    const exec = await executeAgentTaskWithRetry({
      agentName: 'StrategyAgent',
      timeoutMs: 5_000,
      maxRetries: 2,
      taskFn: async () => {
        calls += 1;
        throw Object.assign(new Error('Rate limit hit'), {
          httpStatus: 429,
          errorCategory: 'rate_limit',
          retryAfterMs: 40,
          nonRetryable: false,
          diagnostics: {
            provider: 'Groq SDK',
            model: 'openai/gpt-oss-120b',
            httpStatus: 429,
            errorCategory: 'rate_limit',
            retryable: true,
            retryAfterMs: 40
          }
        });
      }
    });

    assert.equal(exec.ok, false);
    assert.equal(calls, 3, 'maxRetries=2 allows 1 initial + 2 retries = 3 bounded attempts');
    assert.equal(exec.attemptCount, 3);
    assert.equal(exec.diagnostics.retryCount, 2);
    assert.equal(exec.diagnostics.retried, true);
    assert.equal(exec.diagnostics.retryStoppedReason, 'max_retries_exhausted');
    assert.equal(exec.diagnostics.attemptHistory.length, 3);
  });

  it('5. recovers on transient 5xx and aborts immediately without retrying on timeout', async () => {
    let calls5xx = 0;
    const recovered = await executeAgentTaskWithRetry({
      agentName: 'MarketIntelligenceAgent',
      timeoutMs: 5_000,
      maxRetries: 2,
      taskFn: async () => {
        calls5xx += 1;
        if (calls5xx === 1) {
          throw Object.assign(new Error('Upstream 503'), {
            httpStatus: 503,
            errorCategory: 'provider_server_error',
            nonRetryable: false,
            diagnostics: {
              provider: 'Groq SDK',
              model: 'openai/gpt-oss-120b',
              httpStatus: 503,
              errorCategory: 'provider_server_error',
              retryable: true
            }
          });
        }
        return {
          ok: true,
          diagnostics: { provider: 'Groq SDK', model: 'openai/gpt-oss-120b', httpStatus: 200 }
        };
      }
    });

    assert.equal(recovered.ok, true);
    assert.equal(calls5xx, 2);
    assert.equal(recovered.diagnostics.retryCount, 1);
    assert.equal(recovered.diagnostics.recoveredAfterRetry, true);
    assert.equal(recovered.diagnostics.lastErrorHttpStatus, 503);

    let timeoutCalls = 0;
    const timedOutExec = await executeAgentTaskWithRetry({
      agentName: 'StrategyAgent',
      timeoutMs: 60,
      maxRetries: 2,
      taskFn: async () => {
        timeoutCalls += 1;
        await new Promise((r) => setTimeout(r, 200));
        return { ok: true };
      }
    });

    assert.equal(timedOutExec.ok, false);
    assert.equal(timedOutExec.timedOut, true);
    assert.equal(timeoutCalls, 1, 'Timed-out execution must never retry');
    assert.equal(timedOutExec.diagnostics.retryStoppedReason, 'timeout_or_abort');
  });

  it('6. completes full multi-agent pipeline after 429 retry recovery with accurate telemetry', async () => {
    await mockDb.researchRun.create({
      data: {
        competitorId: 'novastack',
        provider: 'tavily',
        status: 'completed',
        startedAt: new Date()
      }
    });
    await mockDb.competitiveEvent.create({
      data: {
        id: 'evt-p8-full-1',
        competitorId: 'novastack',
        title: 'NovaStack enterprise SLA rollout',
        normalizedTitle: 'novastack enterprise sla rollout',
        description: 'Introduced 99.99% SLA for enterprise GPU clusters.',
        category: 'Product',
        eventDate: new Date('2026-05-05T00:00:00.000Z'),
        evidenceQuality: 'full_page',
        sourceUrl: 'https://novastack.example.com/sla'
      }
    });

    const coordinator = createGroqRateLimitCoordinator();
    let strategyAttempts = 0;

    const result = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Assess enterprise GPU SLA impact',
        analysisScope: 'full',
        forceFreshResearch: false
      },
      {
        rateLimitCoordinator: coordinator,
        agentTimeoutMs: 5_000,
        agentMaxRetries: 2,
        includeGapAnalysis: false,
        evidenceLlmFn: async () => ({
          ok: true,
          provider: 'Groq SDK (openai/gpt-oss-120b)',
          model: 'openai/gpt-oss-120b',
          content: JSON.stringify({
            assessments: [{ eventId: 'evt-p8-full-1', rating: 'Strong', ratingRationale: 'Full-page verified.' }],
            contradictions: [],
            unverifiedFlags: []
          })
        }),
        marketLlmFn: async () => ({
          ok: true,
          provider: 'Groq SDK (openai/gpt-oss-120b)',
          model: 'openai/gpt-oss-120b',
          content: JSON.stringify({
            movements: [{
              category: 'Product',
              description: 'Rolled out 99.99% SLA.',
              previousState: 'Insufficient historical baseline',
              newState: '99.99% enterprise SLA',
              occurrenceDate: '2026-05-05',
              strategicSignificance: 'High',
              whyItMatters: 'Raises enterprise reliability bar.',
              supportingEventIds: ['evt-p8-full-1']
            }],
            trends: [{
              title: 'Enterprise SLA competition',
              patternType: 'product',
              observationStatus: 'observed_trend',
              description: 'Enterprise reliability differentiation.',
              supportingEventIds: ['evt-p8-full-1']
            }],
            opportunities: [],
            threats: [],
            predictiveSignals: [],
            strategicFocusShifts: [],
            limitations: []
          })
        }),
        strategyLlmFn: async () => {
          strategyAttempts += 1;
          if (strategyAttempts === 1) {
            return {
              ok: false,
              isFallback: true,
              provider: 'CompIntel Local Fallback (Groq Error)',
              content: '### Local fallback',
              errorDetails: {
                provider: 'Groq SDK',
                model: 'openai/gpt-oss-120b',
                httpStatus: 429,
                errorCategory: 'rate_limit',
                retryable: true,
                retryAfterMs: 120,
                safeMessage: 'Groq API rate limit exceeded (HTTP 429, retryAfterMs=120).'
              }
            };
          }
          return {
            ok: true,
            provider: 'Groq SDK (openai/gpt-oss-120b)',
            model: 'openai/gpt-oss-120b',
            httpStatus: 200,
            content: JSON.stringify({
              strengths: [{ point: '99.99% enterprise cluster SLA', supportingEventIds: ['evt-p8-full-1'] }],
              weaknesses: [],
              recommendations: [{
                title: 'Match enterprise cluster SLA tier',
                category: 'Competitive differentiation',
                businessObjective: 'Prevent enterprise churn',
                description: 'Publish competitive 99.99% SLA with credit backing.',
                action: 'Update enterprise SLA terms.',
                rationale: 'Responds directly to NovaStack 99.99% SLA launch.',
                priority: 'HIGH',
                complexity: 'Medium',
                nextSteps: ['Approve SLA terms'],
                supportingEventIds: ['evt-p8-full-1']
              }],
              assumptions: [],
              limitations: []
            })
          };
        }
      }
    );

    assert.equal(strategyAttempts, 2);
    assert.equal(result.status, 'completed');
    assert.equal(result.agentStatuses.StrategyAgent.status, 'completed');
    assert.equal(result.agentStatuses.StrategyAgent.retried, true);
    assert.equal(result.agentStatuses.StrategyAgent.retryCount, 1);
    assert.equal(result.agentStatuses.StrategyAgent.fallbackUsed, false);
    assert.ok(result.agentStatuses.StrategyAgent.waitDurationMs >= 90);
    assert.equal(result.report.strategicRecommendations.length, 1);
    assert.equal(result.report.strategyFallbackSummary, null);
  });

  it('7. preserves upstream results, returns honest fallback strategy summary, and marks run partial when StrategyAgent exhausts retries', async () => {
    await mockDb.competitiveEvent.create({
      data: {
        id: 'evt-p8-part-1',
        competitorId: 'novastack',
        title: 'NovaStack launches AI audit pack',
        normalizedTitle: 'novastack launches ai audit pack',
        description: 'Added enterprise compliance audit pack.',
        category: 'Feature',
        eventDate: new Date('2026-05-06T00:00:00.000Z'),
        evidenceQuality: 'full_page',
        sourceUrl: 'https://novastack.example.com/audit-pack'
      }
    });

    const coordinator = createGroqRateLimitCoordinator();
    const res = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Evaluate compliance feature move',
        analysisScope: 'full',
        forceFreshResearch: false
      },
      {
        rateLimitCoordinator: coordinator,
        agentTimeoutMs: 1_500,
        agentMaxRetries: 1,
        includeGapAnalysis: false,
        evidenceLlmFn: async () => ({
          ok: true,
          content: JSON.stringify({
            assessments: [{ eventId: 'evt-p8-part-1', rating: 'Strong', ratingRationale: 'Verified.' }],
            contradictions: [],
            unverifiedFlags: []
          })
        }),
        marketLlmFn: async () => ({
          ok: true,
          content: JSON.stringify({
            movements: [{
              category: 'Product',
              description: 'Launched compliance audit pack.',
              previousState: 'Insufficient historical baseline',
              newState: 'AI audit pack',
              occurrenceDate: '2026-05-06',
              strategicSignificance: 'High',
              whyItMatters: 'Strengthens regulated sales.',
              supportingEventIds: ['evt-p8-part-1']
            }],
            trends: [{
              title: 'Compliance-first packaging',
              patternType: 'product',
              observationStatus: 'observed_trend',
              description: 'Focus on regulated enterprise compliance.',
              supportingEventIds: ['evt-p8-part-1']
            }],
            opportunities: [],
            threats: [{
              title: 'Compliance checklist advantage',
              description: 'Audit pack speeds procurement.',
              category: 'Product',
              severity: 'HIGH',
              potentialImpact: 'High',
              urgency: 'Medium',
              explanation: 'Accelerates regulated deals.',
              supportingEventIds: ['evt-p8-part-1']
            }],
            predictiveSignals: [],
            strategicFocusShifts: [],
            limitations: []
          })
        }),
        strategyLlmFn: async () => ({
          ok: false,
          isFallback: true,
          provider: 'CompIntel Local Fallback (Groq Error)',
          content: '### Local fallback',
          errorDetails: {
            provider: 'Groq SDK',
            model: 'openai/gpt-oss-120b',
            httpStatus: 429,
            errorCategory: 'rate_limit',
            retryable: true,
            retryAfterMs: 28_000,
            safeMessage: 'Groq API rate limit exceeded (HTTP 429, retryAfterMs=28000).'
          }
        })
      }
    );

    assert.equal(res.status, 'partial');
    assert.equal(res.agentStatuses.EvidenceAnalystAgent.status, 'completed');
    assert.equal(res.agentStatuses.MarketIntelligenceAgent.status, 'completed');
    // Never mark a failed LLM call as completed!
    assert.equal(res.agentStatuses.StrategyAgent.status, 'failed');
    assert.equal(res.agentStatuses.StrategyAgent.fallbackUsed, true);
    assert.equal(res.agentStatuses.StrategyAgent.httpStatus, 429);
    assert.equal(res.agentStatuses.StrategyAgent.errorCategory, 'rate_limit');

    // Upstream evidence & market intelligence preserved intact
    assert.equal(res.report.verifiedObservations.length, 1);
    assert.equal(res.report.movements.length, 1);
    assert.equal(res.report.threats.length, 1);
    assert.equal(res.report.strategicRecommendations.length, 0);

    // Honest non-LLM fallback summary generated strictly from validated evidence
    assert.ok(res.report.strategyFallbackSummary);
    assert.equal(res.report.strategyFallbackSummary.isFallback, true);
    assert.equal(res.report.strategyFallbackSummary.source, 'deterministic_evidence_fallback');
    assert.equal(res.report.strategyFallbackSummary.httpStatus, 429);
    assert.equal(res.report.strategyFallbackSummary.preservedFindings[0].eventId, 'evt-p8-part-1');
    assert.equal(res.report.strategyFallbackSummary.preservedSignals.movements.length, 1);
  });

  it('8. maintains strict competitor isolation across shared rate-limit coordinator, retries, and fallbacks', async () => {
    await mockDb.competitiveEvent.create({
      data: {
        id: 'evt-p8-iso-nova',
        competitorId: 'novastack',
        title: 'NovaStack Quantum Encryption Preview',
        normalizedTitle: 'novastack quantum encryption preview',
        description: 'NovaStack announced preview encryption controls.',
        category: 'Feature',
        evidenceQuality: 'full_page',
        sourceUrl: 'https://novastack.example.com/encryption'
      }
    });
    await mockDb.competitiveEvent.create({
      data: {
        id: 'evt-p8-iso-cf',
        competitorId: 'cloudforge',
        title: 'CloudForge Secret Acquisition Rumor',
        normalizedTitle: 'cloudforge secret acquisition rumor',
        description: 'Unrelated CloudForge private confidential acquisition event.',
        category: 'M&A',
        evidenceQuality: 'full_page',
        sourceUrl: 'https://cloudforge.example.com/secret-acq'
      }
    });

    const coordinator = createGroqRateLimitCoordinator();
    const seenPrompts = [];

    const mockHindsight = {
      async queryMemory() {
        return [
          { competitorId: 'novastack', title: 'NovaStack historic node', summary: 'NovaStack historic note' },
          { competitorId: 'cloudforge', title: 'CloudForge Confidential Hindsight Leak', summary: 'DO NOT LEAK' }
        ];
      }
    };

    const novaRun = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Analyze NovaStack security roadmap',
        analysisScope: 'full',
        forceFreshResearch: false
      },
      {
        rateLimitCoordinator: coordinator,
        hindsightService: mockHindsight,
        agentTimeoutMs: 2_000,
        agentMaxRetries: 1,
        includeGapAnalysis: false,
        evidenceLlmFn: async (params) => {
          seenPrompts.push(JSON.stringify(params));
          return {
            ok: true,
            content: JSON.stringify({
              assessments: [{ eventId: 'evt-p8-iso-nova', rating: 'Strong', ratingRationale: 'Verified.' }],
              contradictions: [],
              unverifiedFlags: []
            })
          };
        },
        marketLlmFn: async (params) => {
          seenPrompts.push(JSON.stringify(params));
          return {
            ok: true,
            content: JSON.stringify({
              movements: [{
                category: 'Technology',
                description: 'NovaStack encryption rollout.',
                previousState: 'Insufficient baseline',
                newState: 'Encryption preview',
                strategicSignificance: 'Medium',
                whyItMatters: 'Security upgrade.',
                supportingEventIds: ['evt-p8-iso-nova']
              }],
              trends: [],
              opportunities: [],
              threats: [],
              predictiveSignals: [],
              strategicFocusShifts: [],
              limitations: []
            })
          };
        },
        strategyLlmFn: async (params) => {
          seenPrompts.push(JSON.stringify(params));
          return {
            ok: false,
            isFallback: true,
            provider: 'CompIntel Local Fallback (Groq Error)',
            content: '### Fallback',
            errorDetails: {
              httpStatus: 429,
              errorCategory: 'rate_limit',
              retryable: true,
              retryAfterMs: 15_000
            }
          };
        }
      }
    );

    const serializedRun = JSON.stringify(novaRun);
    assert.ok(!serializedRun.includes('CloudForge'));
    assert.ok(!serializedRun.includes('DO NOT LEAK'));
    assert.ok(!serializedRun.includes('evt-p8-iso-cf'));
    for (const p of seenPrompts) {
      assert.ok(!p.includes('CloudForge'), 'No CloudForge event or memory may leak into NovaStack agent prompts');
      assert.ok(!p.includes('DO NOT LEAK'));
    }
    assert.equal(novaRun.report.strategyFallbackSummary.competitorId, 'novastack');
    assert.equal(novaRun.report.strategyFallbackSummary.preservedFindings.length, 1);
    assert.equal(novaRun.report.strategyFallbackSummary.preservedFindings[0].eventId, 'evt-p8-iso-nova');
  });
});
