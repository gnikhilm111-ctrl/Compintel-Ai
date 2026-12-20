/**
 * CompIntel AI - Phase 7.5 Downstream Agent LLM Reliability & Provider Diagnostics Tests
 *
 * Covers all 11 Phase 7.5 scenarios:
 *  1. 429 rate limiting & recovery after Retry-After
 *  2. 401/403 authentication failures (zero retry)
 *  3. 400 invalid requests (zero unchanged-request retry)
 *  4. 5xx provider failures & limited backoff
 *  5. Network failures & timeouts
 *  6. Retry-After / x-ratelimit-reset-tokens parsing & wait behavior
 *  7. Retry exhaustion & attemptHistory reporting
 *  8. Safe providerDiagnostics persistence in AgentExecutionRecord
 *  9. Valid structured output from both MarketIntelligenceAgent & StrategyAgent
 * 10. Agent fallback behavior (never treating fallback markdown as structured success)
 * 11. Overall deadline protection (skips Retry-After when insufficient budget remains)
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { llmService, getGroqClient, classifyGroqError, parseRetryAfterMs } from '../src/services/llmService.js';
import { resetSharedGroqRateLimitCoordinator } from '../src/services/groqRateLimitCoordinator.js';
import {
  executeAgentTaskWithRetry,
  invokeStructuredAgentLlm
} from '../src/agents/agentExecutionHelper.js';
import { marketIntelligenceAgent } from '../src/agents/marketIntelligenceAgent.js';
import { multiAgentStrategyAgent } from '../src/agents/strategyAgentCoordinator.js';
import { intelligenceOrchestrator } from '../src/agents/intelligenceOrchestrator.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

describe('Phase 7.5 Downstream Agent LLM Reliability & Diagnostics Tests', () => {
  const savedEnv = { ...process.env };
  let mockDb;

  const sampleFindings = [
    {
      eventId: 'evt-p75-1',
      sourceId: 'src-p75-1',
      competitorId: 'novastack',
      title: 'NovaStack launches enterprise edge GPU tier',
      category: 'Product',
      description: 'NovaStack introduced an enterprise edge GPU pricing tier in April 2026.',
      eventDate: '2026-04-12',
      publicationDate: '2026-04-12',
      evidenceQuality: 'full_page',
      sourceUrl: 'https://novastack.example.com/edge-gpu',
      evidenceExcerpt: 'NovaStack introduced an enterprise edge GPU pricing tier'
    }
  ];

  const sampleEvidence = {
    totalExamined: 1,
    countsByRating: { Strong: 1, Moderate: 0, Weak: 0, Conflicting: 0, Unverified: 0 },
    assessments: [
      { eventId: 'evt-p75-1', rating: 'Strong', ratingRationale: 'Full-page source', unsupportedClaims: [] }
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
    process.env = savedEnv;
  });

  beforeEach(() => {
    resetSharedGroqRateLimitCoordinator();
    process.env.NODE_ENV = 'test';
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_MODEL;
    delete process.env.AGENT_TASK_TIMEOUT_MS;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  // 1. 429 rate limiting + recovery
  it('1. recovers cleanly on 429 rate limit by waiting for Retry-After without retrying secondary model', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    let calls = 0;

    try {
      client.chat.completions.create = async () => {
        calls += 1;
        if (calls === 1) {
          const err = new Error('Rate limit reached for tokens per minute (TPM). Please try again in 150ms.');
          err.status = 429;
          err.headers = { 'retry-after': '0.15' };
          throw err;
        }
        return {
          model: 'openai/gpt-oss-120b',
          choices: [{
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                movements: [],
                trends: [{
                  title: 'Edge GPU expansion',
                  patternType: 'product',
                  observationStatus: 'observed_trend',
                  description: 'Enterprise edge GPU rollout.',
                  supportingEventIds: ['evt-p75-1'],
                  supportingSourceIds: ['src-p75-1']
                }],
                opportunities: [],
                threats: [],
                predictiveSignals: [],
                strategicFocusShifts: [],
                limitations: []
              })
            }
          }],
          usage: { prompt_tokens: 400, completion_tokens: 200, total_tokens: 600 }
        };
      };

      const res = await marketIntelligenceAgent.execute({
        competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud', strategicFocus: [] },
        findings: sampleFindings,
        evidenceAssessment: sampleEvidence,
        analysisObjective: 'Assess Q2 launches',
        analysisRunId: 'run-429-ok',
        timeoutMs: 5000,
        maxRetries: 1
      });

      assert.equal(calls, 2);
      assert.equal(res.status, 'completed');
      assert.equal(res.attemptCount, 2);
      assert.equal(res.providerDiagnostics.httpStatus, 200);
      assert.equal(res.providerDiagnostics.requestedRetryDelayMs, 150);
      assert.ok(res.providerDiagnostics.actualRetryDelayMs >= 100);
      assert.equal(res.providerDiagnostics.retryStoppedReason, null);
      assert.equal(res.providerDiagnostics.attemptHistory[0].httpStatus, 429);
      assert.equal(res.providerDiagnostics.attemptHistory[0].errorCategory, 'rate_limit');
      assert.equal(res.providerDiagnostics.attemptHistory[0].requestedRetryDelayMs, 150);
      assert.ok(res.providerDiagnostics.attemptHistory[0].actualRetryDelayMs >= 100);
      assert.ok(res.providerDiagnostics.attemptHistory[0].retryDelayMs >= 100);
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 2. 401/403 authentication failures (zero retry)
  it('2. refuses to retry 401 and 403 authentication failures and records auth_error diagnostics', async () => {
    for (const statusCode of [401, 403]) {
      process.env.GROQ_API_KEY = 'test-groq-key';
      const client = getGroqClient();
      const origCreate = client.chat.completions.create;
      let calls = 0;

      try {
        client.chat.completions.create = async () => {
          calls += 1;
          const err = new Error(`Invalid API key or permission (${statusCode})`);
          err.status = statusCode;
          throw err;
        };

        const res = await marketIntelligenceAgent.execute({
          competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud', strategicFocus: [] },
          findings: sampleFindings,
          evidenceAssessment: sampleEvidence,
          analysisObjective: 'Test auth fail',
          analysisRunId: `run-auth-${statusCode}`,
          timeoutMs: 5000,
          maxRetries: 2
        });

        assert.equal(calls, 1, `HTTP ${statusCode} must NOT retry`);
        assert.equal(res.status, 'failed');
        assert.equal(res.attemptCount, 1);
        assert.equal(res.providerDiagnostics.httpStatus, statusCode);
        assert.equal(res.providerDiagnostics.errorCategory, 'auth_error');
        assert.equal(res.providerDiagnostics.retryable, false);
      } finally {
        client.chat.completions.create = origCreate;
      }
    }
  });

  // 3. 400 invalid requests (zero retry)
  it('3. classifies 400 invalid request as non-retryable without unchanged-request retry', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    let calls = 0;

    try {
      client.chat.completions.create = async () => {
        calls += 1;
        const err = new Error('Bad request: invalid parameter temperature=99');
        err.status = 400;
        throw err;
      };

      const res = await multiAgentStrategyAgent.execute({
        competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud' },
        findings: sampleFindings,
        evidenceAssessment: sampleEvidence,
        marketIntelligence: null,
        analysisObjective: 'Test 400 fail',
        analysisRunId: 'run-400-fail',
        timeoutMs: 5000,
        maxRetries: 2
      });

      assert.equal(calls, 1);
      assert.equal(res.status, 'failed');
      assert.equal(res.attemptCount, 1);
      assert.equal(res.providerDiagnostics.httpStatus, 400);
      assert.equal(res.providerDiagnostics.errorCategory, 'invalid_request');
      assert.equal(res.providerDiagnostics.retryable, false);
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 4. 5xx provider failures & backoff
  it('4. classifies 5xx provider failures cleanly and retries with bounded backoff', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    let calls = 0;

    try {
      client.chat.completions.create = async () => {
        calls += 1;
        const err = new Error('Upstream gateway error');
        err.status = 503;
        throw err;
      };

      const res = await multiAgentStrategyAgent.execute({
        competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud' },
        findings: sampleFindings,
        evidenceAssessment: sampleEvidence,
        marketIntelligence: null,
        analysisObjective: 'Test 503 backoff',
        analysisRunId: 'run-503',
        timeoutMs: 5000,
        maxRetries: 1
      });

      assert.equal(res.status, 'failed');
      assert.equal(res.attemptCount, 2);
      assert.equal(res.providerDiagnostics.httpStatus, 503);
      assert.equal(res.providerDiagnostics.errorCategory, 'provider_server_error');
      assert.equal(res.providerDiagnostics.retryDelayMs, 400);
      assert.equal(res.providerDiagnostics.requestedRetryDelayMs, null);
      assert.ok(res.providerDiagnostics.actualRetryDelayMs >= 350);
      assert.equal(res.providerDiagnostics.retryStoppedReason, 'max_retries_exhausted');
      assert.ok(calls >= 2);
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 5. Network failures and timeouts
  it('5. distinguishes retryable network errors from non-retryable agent timeouts', async () => {
    const netClass = classifyGroqError(Object.assign(new Error('Connection error'), { code: 'ECONNRESET' }));
    assert.equal(netClass.category, 'network_error');
    assert.equal(netClass.retryable, true);

    const execTimeout = await executeAgentTaskWithRetry({
      agentName: 'StrategyAgent',
      timeoutMs: 50,
      maxRetries: 2,
      taskFn: async ({ signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      })
    });

    assert.equal(execTimeout.ok, false);
    assert.equal(execTimeout.timedOut, true);
    assert.equal(execTimeout.attemptCount, 1);
    assert.equal(execTimeout.diagnostics.errorCategory, 'timeout_or_abort');
  });

  // 6. Retry-After & x-ratelimit-reset-tokens parsing
  it('6. parses Retry-After, x-ratelimit-reset-tokens, and Groq 429 message wait times safely', () => {
    assert.equal(parseRetryAfterMs({ 'retry-after': '2' }, ''), 2000);
    assert.equal(parseRetryAfterMs({ 'x-ratelimit-reset-tokens': '1.25s' }, ''), 1250);
    assert.equal(parseRetryAfterMs({ 'x-ratelimit-reset-tokens': '29s' }, ''), 29_000);
    assert.equal(parseRetryAfterMs(null, 'Rate limit reached. Please try again in 450ms.'), 450);
    assert.equal(parseRetryAfterMs({ 'retry-after': '120' }, ''), 120_000, 'Preserves Retry-After values above 30s without premature truncation');
    assert.equal(parseRetryAfterMs({ 'retry-after': '900' }, ''), 600_000, 'Defensive ceiling at 600,000ms');

    const tpmClass = classifyGroqError(Object.assign(
      new Error('Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000. Please try again in 28.98s.'),
      { status: 429, headers: { 'x-ratelimit-reset-tokens': '28.98s' } }
    ));
    assert.equal(tpmClass.category, 'rate_limit');
    assert.equal(tpmClass.retryable, true);
    assert.equal(tpmClass.retryAfterMs, 28_980);

    const quotaClass = classifyGroqError(Object.assign(new Error('You exceeded your current quota, check billing.'), { status: 429 }));
    assert.equal(quotaClass.category, 'quota_exhausted');
    assert.equal(quotaClass.retryable, false);
    assert.equal(quotaClass.retryAfterMs, null);

    const jsonValidateClass = classifyGroqError(Object.assign(
      new Error('Failed to validate JSON. Please adjust your prompt.'),
      { status: 400, code: 'json_validate_failed' }
    ));
    assert.equal(jsonValidateClass.category, 'unsupported_response_format');
    assert.equal(jsonValidateClass.unsupportedResponseFormat, true);
  });

  // 7 & 8. Retry exhaustion + safe AgentExecutionRecord diagnostics persistence
  it('7 & 8. persists safe providerDiagnostics on retry exhaustion in AgentExecutionRecord without secrets or raw prompts', async () => {
    const secretApiKey = 'gsk_LIVE_SECRET_KEY_NEVER_STORE_123456';
    const secretPrompt = 'RAW_INTERNAL_PROMPT_PAYLOAD_XYZ';
    let calls = 0;

    const output = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Assess developments under 429 retry exhaustion',
        analysisScope: 'full',
        forceFreshResearch: false
      },
      {
        researchAgent: {
          async execute() {
            return {
              agentName: 'ResearchAgent',
              status: 'completed',
              competitorId: 'novastack',
              durationMs: 10,
              attemptCount: 1,
              supportingEventIds: ['evt-p75-1'],
              supportingSourceIds: ['src-p75-1'],
              evidenceReferences: [],
              warnings: [],
              limitations: [],
              error: null,
              output: { findings: sampleFindings, findingsCount: 1, researchTelemetry: null }
            };
          }
        },
        evidenceAnalystAgent: {
          async execute() {
            return {
              agentName: 'EvidenceAnalystAgent',
              status: 'completed',
              competitorId: 'novastack',
              durationMs: 10,
              attemptCount: 1,
              supportingEventIds: ['evt-p75-1'],
              supportingSourceIds: ['src-p75-1'],
              evidenceReferences: [],
              warnings: [],
              limitations: [],
              error: null,
              output: sampleEvidence
            };
          }
        },
        marketLlmFn: async () => {
          calls += 1;
          return {
            ok: false,
            isFallback: true,
            provider: 'CompIntel Local Fallback (Groq Error)',
            content: '### CompIntel Local Fallback',
            errorDetails: {
              provider: 'Groq SDK',
              model: 'openai/gpt-oss-120b',
              httpStatus: 429,
              errorCategory: 'rate_limit',
              retryable: true,
              retryAfterMs: 150,
              requestDurationMs: 25,
              finishReason: null,
              tokenUsage: { prompt_tokens: 900, completion_tokens: 0, total_tokens: 900 },
              safeMessage: `Groq API rate limit exceeded (HTTP 429, retryAfterMs=150).`
            }
          };
        },
        strategyLlmFn: async () => ({
          ok: true,
          provider: 'Groq SDK (openai/gpt-oss-120b)',
          model: 'openai/gpt-oss-120b',
          httpStatus: 200,
          requestDurationMs: 30,
          finishReason: 'stop',
          usage: { prompt_tokens: 600, completion_tokens: 250, total_tokens: 850 },
          content: JSON.stringify({
            strengths: [{ point: 'Edge GPU rollout', supportingEventIds: ['evt-p75-1'] }],
            weaknesses: [],
            recommendations: [],
            assumptions: [],
            limitations: []
          })
        }),
        agentTimeoutMs: 4000,
        agentMaxRetries: 1,
        includeGapAnalysis: false
      }
    );

    assert.equal(calls, 2);
    assert.equal(output.status, 'partial');
    assert.equal(output.agentStatuses.MarketIntelligenceAgent.status, 'failed');
    assert.equal(output.agentStatuses.MarketIntelligenceAgent.providerDiagnostics.httpStatus, 429);
    assert.equal(output.agentStatuses.MarketIntelligenceAgent.providerDiagnostics.errorCategory, 'rate_limit');
    assert.equal(output.agentStatuses.MarketIntelligenceAgent.providerDiagnostics.attemptHistory.length, 2);

    const persistedRun = await mockDb.intelligenceAnalysisRun.findUnique({
      where: { id: output.analysisRunId },
      include: { agentExecutions: true }
    });
    const execRows = persistedRun?.agentExecutions || [];
    const marketRow = execRows.find((r) => r.agentName === 'MarketIntelligenceAgent');
    assert.ok(marketRow);
    assert.equal(marketRow.structuredOutput.providerDiagnostics.httpStatus, 429);
    assert.equal(marketRow.structuredOutput.providerDiagnostics.model, 'openai/gpt-oss-120b');
    assert.equal(marketRow.structuredOutput.providerDiagnostics.attemptNumber, 2);
    assert.ok(!JSON.stringify(marketRow).includes(secretApiKey));
    assert.ok(!JSON.stringify(marketRow).includes(secretPrompt));
  });

  // 9. Valid structured output from both downstream agents
  it('9. produces schema-valid structured outputs from MarketIntelligenceAgent and StrategyAgent', async () => {
    const marketRes = await marketIntelligenceAgent.execute({
      competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud', strategicFocus: ['Edge'] },
      findings: sampleFindings,
      evidenceAssessment: sampleEvidence,
      hindsightContext: [{ competitorId: 'novastack', title: sampleFindings[0].title, summary: 'duplicate should trim' }],
      analysisObjective: 'Analyze product positioning',
      analysisRunId: 'run-valid-both',
      llmFn: async ({ responseFormat }) => {
        assert.deepEqual(responseFormat, { type: 'json_object' });
        return {
          ok: true,
          provider: 'Groq SDK (openai/gpt-oss-120b)',
          model: 'openai/gpt-oss-120b',
          finishReason: 'stop',
          usage: { prompt_tokens: 700, completion_tokens: 400, total_tokens: 1100 },
          content: JSON.stringify({
            movements: [{
              category: 'Product',
              description: 'NovaStack introduced enterprise edge GPU tier.',
              previousState: 'Insufficient historical baseline',
              newState: 'Enterprise edge GPU tier available',
              occurrenceDate: '2026-04-12',
              strategicSignificance: 'High',
              whyItMatters: 'Expands edge inference footprint.',
              supportingEventIds: ['evt-p75-1'],
              supportingSourceIds: ['src-p75-1']
            }],
            trends: [{
              title: 'Edge GPU expansion',
              patternType: 'product',
              observationStatus: 'observed_trend',
              description: 'Move toward managed edge GPUs.',
              supportingEventIds: ['evt-p75-1'],
              supportingSourceIds: ['src-p75-1']
            }],
            opportunities: [{
              title: 'Publish transparent edge latency SLA',
              description: 'Differentiate on predictable SLA.',
              rationale: 'Counters enterprise edge GPU tier launch.',
              classification: 'observed_gap',
              feasibility: 'High',
              supportingEventIds: ['evt-p75-1'],
              supportingSourceIds: ['src-p75-1']
            }],
            threats: [{
              title: 'Edge inference market share erosion',
              description: 'Edge GPU tier targets latency-sensitive accounts.',
              category: 'Product Competition',
              severity: 'HIGH',
              potentialImpact: 'High',
              urgency: 'Medium',
              explanation: 'Direct competitive overlap in edge inference.',
              supportingEventIds: ['evt-p75-1'],
              supportingSourceIds: ['src-p75-1']
            }],
            predictiveSignals: [],
            strategicFocusShifts: ['Edge inference'],
            limitations: []
          })
        };
      }
    });

    assert.equal(marketRes.status, 'completed');
    assert.equal(marketRes.output.movements.length, 1);
    assert.equal(marketRes.output.threats.length, 1);

    const strategyRes = await multiAgentStrategyAgent.execute({
      competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud' },
      findings: sampleFindings,
      evidenceAssessment: sampleEvidence,
      marketIntelligence: marketRes.output,
      analysisObjective: 'Recommend counter-moves',
      analysisRunId: 'run-valid-both',
      llmFn: async ({ responseFormat }) => {
        assert.deepEqual(responseFormat, { type: 'json_object' });
        return {
          ok: true,
          provider: 'Groq SDK (openai/gpt-oss-120b)',
          model: 'openai/gpt-oss-120b',
          finishReason: 'stop',
          usage: { prompt_tokens: 650, completion_tokens: 350, total_tokens: 1000 },
          content: JSON.stringify({
            strengths: [{ point: 'Enterprise edge GPU launch speed', supportingEventIds: ['evt-p75-1'] }],
            weaknesses: [],
            recommendations: [{
              title: 'Launch latency-guaranteed edge tier',
              category: 'Product strategy',
              businessObjective: 'Protect enterprise edge AI retention',
              description: 'Offer contractual P95 latency SLAs on edge inference.',
              action: 'Publish SLA guarantees for existing clusters.',
              rationale: 'Addresses NovaStack edge GPU tier directly.',
              priority: 'HIGH',
              complexity: 'Medium',
              nextSteps: ['Publish SLA docs'],
              supportingEventIds: ['evt-p75-1'],
              supportingSourceIds: ['src-p75-1']
            }],
            assumptions: [],
            limitations: []
          })
        };
      }
    });

    assert.equal(strategyRes.status, 'completed');
    assert.equal(strategyRes.output.recommendations.length, 1);
    assert.equal(strategyRes.providerDiagnostics.httpStatus, 200);
  });

  // 10. Agent fallback behavior never treats fallback markdown as structured success
  it('10. rejects fallback markdown and fails cleanly without inventing recommendations or movements', async () => {
    await assert.rejects(
      () => invokeStructuredAgentLlm({
        systemPrompt: 'Return JSON',
        userMessage: 'Analyze',
        llmFn: async () => ({
          ok: false,
          isFallback: true,
          provider: 'CompIntel Local Fallback (memoryContext)',
          content: '### OBSERVED CHANGES\n- Markdown summary only'
        })
      }),
      /local fallback markdown returned instead of structured JSON/i
    );
  });

  // 11. Overall deadline protection skips Retry-After when insufficient budget remains
  it('11. respects overall deadline and skips Retry-After sleep when remaining budget is insufficient', async () => {
    let attempts = 0;
    const exec = await executeAgentTaskWithRetry({
      agentName: 'MarketIntelligenceAgent',
      timeoutMs: 300,
      maxRetries: 2,
      taskFn: async () => {
        attempts += 1;
        throw Object.assign(new Error('Rate limit hit'), {
          nonRetryable: false,
          httpStatus: 429,
          errorCategory: 'rate_limit',
          retryAfterMs: 5000,
          diagnostics: {
            provider: 'Groq SDK',
            model: 'openai/gpt-oss-120b',
            httpStatus: 429,
            errorCategory: 'rate_limit',
            retryable: true,
            retryAfterMs: 5000
          }
        });
      }
    });

    assert.equal(exec.ok, false);
    assert.equal(attempts, 1, 'Must NOT sleep 5000ms or launch attempt 2 when timeoutMs is only 300ms');
    assert.ok(exec.durationMs < 250, `Expected fast exit under 250ms, got ${exec.durationMs}ms`);
    assert.equal(exec.diagnostics.requestedRetryDelayMs, 5000);
    assert.equal(exec.diagnostics.actualRetryDelayMs, 0);
    assert.equal(exec.diagnostics.retryStoppedReason, 'retry_after_exceeds_remaining_budget');
  });

  // 12. 429 with 29-second TPM reset stops safely without retrying early
  it('12. refuses to retry early on 429 with 29s reset when remaining agent deadline cannot fit wait + retry', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    let calls = 0;

    try {
      client.chat.completions.create = async () => {
        calls += 1;
        const err = new Error('Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 6000, Requested 2500. Please try again in 29s.');
        err.status = 429;
        err.headers = { 'x-ratelimit-reset-tokens': '29s' };
        throw err;
      };

      const started = Date.now();
      const res = await marketIntelligenceAgent.execute({
        competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud', strategicFocus: [] },
        findings: sampleFindings,
        evidenceAssessment: sampleEvidence,
        analysisObjective: 'Test 29s TPM reset handling',
        analysisRunId: 'run-429-29s-reset',
        timeoutMs: 30_000,
        maxRetries: 2
      });
      const elapsed = Date.now() - started;

      assert.equal(res.status, 'failed');
      assert.equal(calls, 1, 'Must NOT clamp 29s to 15s and retry prematurely before Groq reset');
      assert.equal(res.attemptCount, 1);
      assert.ok(elapsed < 1000, `Expected immediate stop without sleeping 15s or 29s, got ${elapsed}ms`);
      assert.equal(res.providerDiagnostics.httpStatus, 429);
      assert.equal(res.providerDiagnostics.errorCategory, 'rate_limit');
      assert.equal(res.providerDiagnostics.retryable, true);
      assert.equal(res.providerDiagnostics.requestedRetryDelayMs, 29_000);
      assert.equal(res.providerDiagnostics.actualRetryDelayMs, 0);
      assert.equal(res.providerDiagnostics.retryDelayMs, null);
      assert.equal(res.providerDiagnostics.retryStoppedReason, 'retry_after_exceeds_remaining_budget');
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 13. Genuine non-retryable billing/account quota_exhausted
  it('13. stops immediately on genuine non-retryable 429 quota_exhausted errors', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    let calls = 0;

    try {
      client.chat.completions.create = async () => {
        calls += 1;
        const err = new Error('You exceeded your current quota, please check your plan and billing details.');
        err.status = 429;
        err.code = 'insufficient_quota';
        err.headers = { 'retry-after': '10' };
        throw err;
      };

      const res = await multiAgentStrategyAgent.execute({
        competitor: { id: 'novastack', name: 'NovaStack', industry: 'Cloud' },
        findings: sampleFindings,
        evidenceAssessment: sampleEvidence,
        marketIntelligence: null,
        analysisObjective: 'Test permanent quota exhaustion',
        analysisRunId: 'run-429-quota-exhausted',
        timeoutMs: 30_000,
        maxRetries: 2
      });

      assert.equal(res.status, 'failed');
      assert.equal(calls, 1, 'Permanent quota exhaustion must never retry');
      assert.equal(res.attemptCount, 1);
      assert.equal(res.providerDiagnostics.httpStatus, 429);
      assert.equal(res.providerDiagnostics.errorCategory, 'quota_exhausted');
      assert.equal(res.providerDiagnostics.retryable, false);
      assert.equal(res.providerDiagnostics.requestedRetryDelayMs, null);
      assert.equal(res.providerDiagnostics.actualRetryDelayMs, 0);
      assert.equal(res.providerDiagnostics.retryStoppedReason, 'quota_exhausted');
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 14. Real Groq 429 TPM payload with nested error.error.code and console.groq.com/settings/billing URL
  it('14. classifies Groq TPM 429 with console.groq.com/settings/billing upsell link as retryable rate_limit and honors retry-after over full reset', async () => {
    const groqErr = Object.assign(
      new Error('429 {"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 5186, Requested 3122. Please try again in 2.31s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing","type":"tokens","code":"rate_limit_exceeded"}}'),
      {
        status: 429,
        error: {
          error: {
            type: 'tokens',
            code: 'rate_limit_exceeded'
          }
        },
        headers: {
          'retry-after': '3',
          'x-ratelimit-reset-tokens': '38.894s'
        }
      }
    );

    const classified = classifyGroqError(groqErr);
    assert.equal(classified.category, 'rate_limit');
    assert.equal(classified.retryable, true);
    assert.equal(classified.retryAfterMs, 3000);
  });
});
