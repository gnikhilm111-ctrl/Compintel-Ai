import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../src/server.js';
import { clearAllSessions } from '../src/middleware/security.js';
import { intelligenceOrchestrator } from '../src/agents/intelligenceOrchestrator.js';
import { strategicRepository } from '../src/repositories/strategicRepository.js';
import { executeAgentTaskWithRetry } from '../src/agents/agentExecutionHelper.js';
import { llmService, getGroqClient } from '../src/services/llmService.js';
import { resetSharedGroqRateLimitCoordinator } from '../src/services/groqRateLimitCoordinator.js';
import { liveResearchService } from '../src/services/liveResearchService.js';
import { safeFetchExternalUrl } from '../src/services/safeFetchService.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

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

describe('Phase 7.1 Critical Production Remediation Tests', () => {
  const savedEnv = { ...process.env };

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = 'phase71-remediation-secret-key-012345';
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_MODEL;
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;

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
    clearAllSessions();
    process.env = savedEnv;
  });

  beforeEach(() => {
    resetSharedGroqRateLimitCoordinator();
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = 'phase71-remediation-secret-key-012345';
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_MODEL;
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;
    clearAllSessions();
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  it('Task 1: enforces requireWriteAuth & CSRF across POST /api/chat, /api/analysis/strategy, and /api/analysis/competitive', async () => {
    const protectedEndpoints = [
      { path: '/api/chat', payload: { message: 'Summarize NovaStack' } },
      { path: '/api/analysis/strategy', payload: { query: 'Evaluate NovaStack' } },
      { path: '/api/analysis/competitive', payload: { query: 'Evaluate CloudForge' } }
    ];

    // 1. Anonymous requests rejected (401)
    for (const ep of protectedEndpoints) {
      const anon = await reqJson(ep.path, { method: 'POST', body: JSON.stringify(ep.payload) });
      assert.equal(anon.status, 401, `Anonymous ${ep.path} must return 401`);
    }

    // 2. Establish cookie session + CSRF token
    const login = await reqJson('/api/auth/session', {
      method: 'POST',
      body: JSON.stringify({ apiKey: 'phase71-remediation-secret-key-012345' })
    });
    assert.equal(login.status, 200);
    const cookiePair = (login.headers.get('set-cookie') || '').split(';')[0];
    const csrfToken = login.body.csrfToken;

    // 3. Invalid or missing CSRF rejected (403); valid session + CSRF succeeds (200)
    for (const ep of protectedEndpoints) {
      const badCsrf = await reqJson(ep.path, {
        method: 'POST',
        headers: { Cookie: cookiePair, 'x-csrf-token': 'bad-csrf-token' },
        body: JSON.stringify(ep.payload)
      });
      assert.equal(badCsrf.status, 403, `Invalid CSRF on ${ep.path} must return 403`);

      const valid = await reqJson(ep.path, {
        method: 'POST',
        headers: { Cookie: cookiePair, 'x-csrf-token': csrfToken },
        body: JSON.stringify(ep.payload)
      });
      assert.equal(valid.status, 200, `Authenticated ${ep.path} must return 200`);
      assert.equal(valid.body.success, true);
    }
  });

  it('Task 2: prevents overlapping orchestrator runs per competitor, allows independent competitors, and upserts artifacts cleanly', async () => {
    let releaseFirst;
    const gate = new Promise((resolve) => { releaseFirst = resolve; });

    const slowResearchStub = {
      async execute({ competitor }) {
        if (competitor.id === 'novastack') {
          await gate;
        }
        return {
          agentName: 'ResearchAgent',
          status: 'completed',
          competitorId: competitor.id,
          durationMs: 5,
          attemptCount: 1,
          supportingEventIds: [],
          supportingSourceIds: [],
          evidenceReferences: [],
          warnings: [],
          limitations: [],
          error: null,
          output: { findings: [], researchTelemetry: null }
        };
      }
    };

    const firstNovaPromise = intelligenceOrchestrator.analyze(
      { competitorId: 'novastack', analysisObjective: 'Assess pricing', analysisScope: 'evidence_only' },
      { researchAgent: slowResearchStub, includeGapAnalysis: false }
    );

    await new Promise((r) => setTimeout(r, 20));

    // Concurrent same-competitor analysis returns already_running
    const secondNova = await intelligenceOrchestrator.analyze(
      { competitorId: 'novastack', analysisObjective: 'Duplicate run', analysisScope: 'evidence_only' },
      { researchAgent: slowResearchStub, includeGapAnalysis: false }
    );
    assert.equal(secondNova.status, 'already_running');

    // HTTP POST /api/intelligence/analyze returns 409 when same competitor is already active
    const httpOverlap = await reqJson('/api/intelligence/analyze', {
      method: 'POST',
      headers: { 'x-api-key': 'phase71-remediation-secret-key-012345' },
      body: JSON.stringify({ competitorId: 'novastack', analysisObjective: 'HTTP overlap', analysisScope: 'evidence_only' })
    });
    assert.equal(httpOverlap.status, 409);

    // Different competitor runs independently without waiting on NovaStack lock
    const cloudForgeRes = await intelligenceOrchestrator.analyze(
      { competitorId: 'cloudforge', analysisObjective: 'Assess DevSecOps', analysisScope: 'evidence_only' },
      { researchAgent: slowResearchStub, includeGapAnalysis: false }
    );
    assert.equal(cloudForgeRes.status, 'completed');

    releaseFirst();
    const firstNovaRes = await firstNovaPromise;
    assert.equal(firstNovaRes.status, 'completed');

    // Lock released even on error -> subsequent run succeeds
    const failingResearchStub = {
      async execute() {
        throw new Error('Injected orchestrator boom');
      }
    };
    await assert.rejects(
      () => intelligenceOrchestrator.analyze(
        { competitorId: 'novastack', analysisObjective: 'Error lock cleanup', analysisScope: 'evidence_only' },
        { researchAgent: failingResearchStub, includeGapAnalysis: false }
      ),
      /Injected orchestrator boom/
    );

    const postErrorRun = await intelligenceOrchestrator.analyze(
      { competitorId: 'novastack', analysisObjective: 'Post-error run', analysisScope: 'evidence_only' },
      { researchAgent: slowResearchStub, includeGapAnalysis: false }
    );
    assert.equal(postErrorRun.status, 'completed');

    // Transactional upsert merges evidence IDs cleanly across repeated saves
    await strategicRepository.saveStrategicArtifactsTx({
      competitorId: 'novastack',
      analysisRunId: 'run-1',
      movements: [{ category: 'Pricing', newState: 'Enterprise tier update', description: 'Desc', whyItMatters: 'Matters', supportingEventIds: ['evt-a'], supportingSourceIds: ['src-a'] }],
      threats: [{ title: 'Pricing Pressure', rationale: 'Cut prices', supportingEventIds: ['evt-a'], supportingSourceIds: [] }],
      opportunities: [{ title: 'Midmarket Gap', rationale: 'Gap observed', supportingEventIds: ['evt-a'], supportingSourceIds: [] }],
      predictiveSignals: [{ title: 'Recurring Pricing Focus', description: '2 events', observedPattern: 'Cut prices', futureImplication: 'May continue', supportingEventIds: ['evt-a'], supportingSourceIds: [] }],
      recommendations: [{ title: 'Differentiate Support SLA', action: 'Add SLA', rationale: 'Compete on reliability', supportingEventIds: ['evt-a'], supportingSourceIds: [] }]
    });

    const secondSave = await strategicRepository.saveStrategicArtifactsTx({
      competitorId: 'novastack',
      analysisRunId: 'run-2',
      movements: [{ category: 'Pricing', newState: 'Enterprise tier update', description: 'Desc', whyItMatters: 'Matters', supportingEventIds: ['evt-b'], supportingSourceIds: ['src-b'] }],
      threats: [{ title: 'Pricing Pressure', rationale: 'Cut prices further', supportingEventIds: ['evt-b'], supportingSourceIds: [] }],
      opportunities: [{ title: 'Midmarket Gap', rationale: 'Gap confirmed', supportingEventIds: ['evt-b'], supportingSourceIds: [] }],
      predictiveSignals: [{ title: 'Recurring Pricing Focus', description: '3 events', observedPattern: 'Cut prices', futureImplication: 'Continues', supportingEventIds: ['evt-b'], supportingSourceIds: [] }],
      recommendations: [{ title: 'Differentiate Support SLA', action: 'Add SLA', rationale: 'Compete on reliability', supportingEventIds: ['evt-b'], supportingSourceIds: [] }]
    });

    assert.deepEqual(secondSave.movements[0].supportingEventIds, ['evt-a', 'evt-b']);
    assert.deepEqual(secondSave.threats[0].supportingEventIds, ['evt-a', 'evt-b']);
    assert.deepEqual(secondSave.recommendations[0].supportingEventIds, ['evt-a', 'evt-b']);
  });

  it('Task 3: does not retry fallback model on Groq 401/403/429 or timeouts, while falling back on 503 model errors', async () => {
    process.env.GROQ_API_KEY = 'gsk_phase71_mock_key_123456';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;

    try {
      // 1. 401 Unauthorized -> no fallback model attempt
      let calls401 = 0;
      client.chat.completions.create = async () => {
        calls401 += 1;
        const err = new Error('Invalid API key');
        err.status = 401;
        throw err;
      };
      const res401 = await llmService.generateCompletion({ userMessage: 'Test 401' });
      assert.equal(calls401, 1);
      assert.ok(res401.provider.startsWith('CompIntel Local Fallback'));

      // 2. 403 Forbidden -> no fallback
      let calls403 = 0;
      client.chat.completions.create = async () => {
        calls403 += 1;
        const err = new Error('Forbidden');
        err.status = 403;
        throw err;
      };
      await llmService.generateCompletion({ userMessage: 'Test 403' });
      assert.equal(calls403, 1);

      // 3. 429 Rate limit -> no fallback
      let calls429 = 0;
      client.chat.completions.create = async () => {
        calls429 += 1;
        const err = new Error('Rate limit exceeded');
        err.status = 429;
        throw err;
      };
      await llmService.generateCompletion({ userMessage: 'Test 429' });
      assert.equal(calls429, 1);

      // 4. 503 transient / model-specific error -> falls back cleanly to openai/gpt-oss-20b
      const modelsTried = [];
      client.chat.completions.create = async (params) => {
        modelsTried.push(params.model);
        if (modelsTried.length === 1) {
          const err = new Error('Model overloaded');
          err.status = 503;
          throw err;
        }
        return { choices: [{ message: { content: 'Fallback model answer' } }] };
      };
      const resFallback = await llmService.generateCompletion({ userMessage: 'Test 503 fallback' });
      assert.deepEqual(modelsTried, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
      assert.equal(resFallback.content, 'Fallback model answer');

      // 4b. Configurable GROQ_MODEL + 404 model_not_found fallback to openai/gpt-oss-20b
      process.env.GROQ_MODEL = 'qwen/qwen3.8-27b';
      const customModelsTried = [];
      client.chat.completions.create = async (params) => {
        customModelsTried.push(params.model);
        if (customModelsTried.length === 1) {
          const err = new Error('Model not found');
          err.status = 404;
          throw err;
        }
        return { choices: [{ message: { content: 'Custom 404 fallback answer' } }] };
      };
      const resCustom404 = await llmService.generateCompletion({ userMessage: 'Test GROQ_MODEL 404 fallback' });
      assert.deepEqual(customModelsTried, ['qwen/qwen3.8-27b', 'openai/gpt-oss-20b']);
      assert.equal(resCustom404.provider, 'Groq SDK (openai/gpt-oss-20b)');
      assert.equal(resCustom404.content, 'Custom 404 fallback answer');
      delete process.env.GROQ_MODEL;

      // 5. Cumulative timeout aborts without invoking second model
      let callsTimeout = 0;
      client.chat.completions.create = async (_params, reqOpts) => {
        callsTimeout += 1;
        return new Promise((_resolve, reject) => {
          reqOpts?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('Aborted due to timeout');
            abortErr.name = 'AbortError';
            reject(abortErr);
          }, { once: true });
        });
      };
      const resTimeout = await llmService.generateCompletion({
        userMessage: 'Test cumulative timeout',
        timeoutMs: 60
      });
      assert.equal(callsTimeout, 1);
      assert.ok(resTimeout.provider.startsWith('CompIntel Local Fallback'));
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  it('Task 4: propagates AbortSignal on agent timeouts and halts retries + downstream calls', async () => {
    // 1. executeAgentTaskWithRetry aborts signal and does NOT retry after timeout even when maxRetries=2
    let attempts = 0;
    let signalAbortedObserved = false;
    const exec = await executeAgentTaskWithRetry({
      agentName: 'TestTimeoutAgent',
      timeoutMs: 40,
      maxRetries: 2,
      taskFn: async ({ signal }) => {
        attempts += 1;
        await new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            signalAbortedObserved = true;
            resolve();
          }, { once: true });
          setTimeout(resolve, 400);
        });
        return 'late-result';
      }
    });

    assert.equal(exec.ok, false);
    assert.equal(exec.timedOut, true);
    assert.equal(attempts, 1, 'Timed-out agent must NOT launch additional retries');
    assert.equal(signalAbortedObserved, true, 'AbortSignal must fire on timeout');

    // 2. liveResearchService stops search loop immediately when AbortSignal fires mid-run
    process.env.RESEARCH_MAX_QUERIES = '4';
    const controller = new AbortController();
    let searchCalls = 0;
    let llmCalled = false;

    await assert.rejects(
      () => liveResearchService.researchCompetitor({
        competitorId: 'novastack',
        signal: controller.signal,
        provider: {
          name: 'mock-abort-provider',
          async search() {
            searchCalls += 1;
            controller.abort();
            return { status: 'ok', results: [] };
          }
        },
        llmFn: async () => {
          llmCalled = true;
          return { content: '[]', provider: 'mock' };
        }
      }),
      /aborted/i
    );
    assert.equal(searchCalls, 1, 'Aborted research must halt remaining search queries');
    assert.equal(llmCalled, false, 'Aborted research must not invoke LLM extraction');

    // 3. safeFetchExternalUrl aborts immediately if caller signal is already aborted
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      () => safeFetchExternalUrl('https://novastack.io/news', {
        signal: preAborted.signal,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }]
      }),
      (err) => err.code === 'ABORT_ERR'
    );
  });
});
