/**
 * CompIntel AI - Phase 7.4 Groq Structured Extraction Reliability Tests
 *
 * Covers all 15 Phase 7.4 regression scenarios + end-to-end mocked research extraction:
 *  1. Valid JSON array
 *  2. Valid { "events": [...] } wrapper
 *  3. Alternative wrapper keys (results, items, data, extractedEvents, extracted_events)
 *  4. Single event object (and non-event object rejection)
 *  5. Markdown-fenced JSON & <think> blocks
 *  6. Prose surrounding valid JSON (ignoring unrelated brackets/prose objects)
 *  7. Truncated array recovering multiple complete objects
 *  8. Incomplete object rejection (zero fabricated fields)
 *  9. Invalid evidence URL rejection
 * 10. Event validation after truncated-array recovery
 * 11. JSON mode request propagation (research extraction opts in; general chat stays default)
 * 12. Unsupported JSON mode graceful single-model retry without response_format
 * 13. Groq empty response handling
 * 14. Accurate `extraction_failed` status when usable sources exist but parsing fails
 * 15. Safe ResearchRun diagnostic persistence (never storing raw LLM text or secrets)
 * 16. Mocked end-to-end research extraction flow persisting validated CompetitiveEvent rows
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  liveResearchService,
  parseExtractedEventsJson,
  validateExtractedResearchEvent
} from '../src/services/liveResearchService.js';
import { llmService, getGroqClient } from '../src/services/llmService.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

describe('Phase 7.4 Groq Structured Extraction Reliability Tests', () => {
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
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;
    delete process.env.HINDSIGHT_API_KEY;
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  const sampleEvent = (idx = 1) => ({
    competitorId: 'novastack',
    title: `NovaStack launches feature #${idx}`,
    category: 'Product',
    description: `NovaStack released verified update #${idx} in Q2 2026.`,
    eventDate: '2026-04-10',
    publicationDate: '2026-04-10',
    sourceUrl: `https://novastack.example.com/news-${idx}`,
    sourceTitle: `NovaStack News #${idx}`,
    evidenceExcerpt: `NovaStack released verified update #${idx} in Q2 2026.`,
    strategicImplications: 'Expands enterprise capability.',
    severity: 'HIGH'
  });

  // 1. Valid JSON array
  it('1. parses valid direct JSON array with metadata', () => {
    const res = parseExtractedEventsJson(JSON.stringify([sampleEvent(1)]));
    assert.equal(res.ok, true);
    assert.equal(res.parseSuccess, true);
    assert.equal(res.parserStrategy, 'direct_array');
    assert.equal(res.truncationDetected, false);
    assert.equal(res.events.length, 1);
    assert.equal(res.recoveredObjectCount, 1);
    assert.equal(res.parserErrorCategory, null);
  });

  // 2. Valid { "events": [...] } wrapper
  it('2. parses valid { "events": [...] } wrapper object', () => {
    const res = parseExtractedEventsJson(JSON.stringify({ events: [sampleEvent(1), sampleEvent(2)] }));
    assert.equal(res.ok, true);
    assert.equal(res.parserStrategy, 'wrapper_events');
    assert.equal(res.events.length, 2);
    assert.equal(res.recoveredObjectCount, 2);
  });

  // 3. Alternative wrapper keys
  it('3. supports alternative wrapper keys (results, items, data, extractedEvents, extracted_events)', () => {
    for (const key of ['results', 'items', 'data', 'extractedEvents', 'extracted_events']) {
      const res = parseExtractedEventsJson(JSON.stringify({ [key]: [sampleEvent(1)] }));
      assert.equal(res.ok, true, `Expected wrapper key '${key}' to succeed`);
      assert.equal(res.parserStrategy, `wrapper_${key}`);
      assert.equal(res.events.length, 1);
    }
  });

  // 4. Single event object (and rejects non-event JSON objects)
  it('4. supports a valid single event object and rejects unrelated non-event JSON objects', () => {
    const singleRes = parseExtractedEventsJson(JSON.stringify(sampleEvent(1)));
    assert.equal(singleRes.ok, true);
    assert.equal(singleRes.parserStrategy, 'single_event_object');
    assert.equal(singleRes.events.length, 1);

    const nonEventRes = parseExtractedEventsJson(JSON.stringify({ status: 'ok', message: 'No events found' }));
    assert.equal(nonEventRes.ok, false);
    assert.equal(nonEventRes.parserErrorCategory, 'unsupported_json_shape');
    assert.equal(nonEventRes.events.length, 0);
  });

  // 5. Markdown-fenced JSON
  it('5. parses markdown-fenced JSON and strips <think> reasoning tags', () => {
    const fenced = `<think>Evaluating sources...</think>\n\`\`\`json\n${JSON.stringify({ events: [sampleEvent(1)] }, null, 2)}\n\`\`\``;
    const res = parseExtractedEventsJson(fenced);
    assert.equal(res.ok, true);
    assert.equal(res.parserStrategy, 'wrapper_events');
    assert.equal(res.events.length, 1);
  });

  // 6. Prose surrounding valid JSON
  it('6. extracts valid JSON surrounded by prose while ignoring unrelated prose brackets', () => {
    const withProse = `Note [1, 2] and [redacted-tag]: I found {"note": true} in text.\nHere is the payload:\n${JSON.stringify({ events: [sampleEvent(1)] })}\nEnd of summary.`;
    const res = parseExtractedEventsJson(withProse);
    assert.equal(res.ok, true);
    assert.equal(res.events.length, 1);
    assert.equal(res.events[0].title, 'NovaStack launches feature #1');
  });

  // 7. Truncated array with multiple complete objects
  it('7. recovers multiple complete event objects from a truncated array or wrapper without inventing trailing fields', () => {
    const e1 = JSON.stringify(sampleEvent(1));
    const e2 = JSON.stringify(sampleEvent(2));
    const truncatedWrapper = `{"events":[${e1},${e2},{"competitorId":"novastack","title":"Cut off mid-stream","description":"Unfinished`;

    const res = parseExtractedEventsJson(truncatedWrapper);
    assert.equal(res.ok, true);
    assert.equal(res.parseSuccess, true);
    assert.equal(res.parserStrategy, 'truncated_array_recovery');
    assert.equal(res.truncationDetected, true);
    assert.equal(res.parserErrorCategory, 'truncated_partial_recovery');
    assert.equal(res.recoveredObjectCount, 2);
    assert.equal(res.events.length, 2);
    assert.equal(res.events[1].title, 'NovaStack launches feature #2');
  });

  // 8. Incomplete object rejection
  it('8. rejects incomplete truncated JSON when zero complete event objects closed', () => {
    const incompleteOnly = '{"events":[{"competitorId":"novastack","title":"Unfinished object"';
    const res = parseExtractedEventsJson(incompleteOnly);
    assert.equal(res.ok, false);
    assert.equal(res.parseSuccess, false);
    assert.equal(res.truncationDetected, true);
    assert.equal(res.parserErrorCategory, 'truncated_no_complete_objects');
    assert.equal(res.events.length, 0);
  });

  // 9. Invalid evidence URL rejection
  it('9. rejects candidate events whose sourceUrl is not in discoveredSourcesByUrl', () => {
    const discoveredSourcesByUrl = new Map([
      ['https://novastack.example.com/news-1', { url: 'https://novastack.example.com/news-1', title: 'Valid', accessStatus: 'fetched', publishedDate: '2026-04-10' }]
    ]);
    const check = validateExtractedResearchEvent(
      { ...sampleEvent(1), sourceUrl: 'https://fabricated.example.com/hallucinated' },
      { competitor: { id: 'novastack', name: 'NovaStack' }, discoveredSourcesByUrl }
    );
    assert.equal(check.valid, false);
    assert.match(check.reason, /does not match any retrieved research source/i);
  });

  // 10. Event validation after recovery
  it('10. validates recovered objects strictly after truncated-array recovery', () => {
    const validEvt = sampleEvent(1);
    const badCatEvt = { ...sampleEvent(1), category: 'InvalidCategoryXYZ' };
    const truncated = `[${JSON.stringify(validEvt)}, ${JSON.stringify(badCatEvt)}, {"title":"Incomplete`;

    const parsed = parseExtractedEventsJson(truncated);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.events.length, 2);

    const discoveredSourcesByUrl = new Map([
      ['https://novastack.example.com/news-1', { url: 'https://novastack.example.com/news-1', title: 'Valid', accessStatus: 'fetched', publishedDate: '2026-04-10' }]
    ]);

    const accepted = [];
    const rejected = [];
    for (const c of parsed.events) {
      const check = validateExtractedResearchEvent(c, {
        competitor: { id: 'novastack', name: 'NovaStack' },
        discoveredSourcesByUrl
      });
      if (check.valid) accepted.push(check.event);
      else rejected.push(check.reason);
    }
    assert.equal(accepted.length, 1);
    assert.equal(rejected.length, 1);
  });

  // 11. JSON mode request propagation (and non-propagation for general chat)
  it('11. forwards responseFormat: { type: "json_object" } in structured extraction while keeping general calls unset', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    const seenResponseFormats = [];

    try {
      client.chat.completions.create = async (params) => {
        seenResponseFormats.push(params.response_format ?? null);
        return {
          model: 'openai/gpt-oss-120b',
          choices: [{ finish_reason: 'stop', message: { content: '{"events":[]}' } }],
          usage: { total_tokens: 100 }
        };
      };

      // General chat call should NOT send response_format
      await llmService.generateCompletion({ userMessage: 'Summarize NovaStack pricing strategy' });
      assert.equal(seenResponseFormats[0], null);

      // Live research extraction call SHOULD send response_format: { type: 'json_object' }
      await liveResearchService.researchCompetitor({
        competitorId: 'novastack',
        provider: {
          name: 'tavily',
          async search({ query }) {
            if (!query.includes('product launch')) return { status: 'ok', results: [] };
            return {
              status: 'ok',
              results: [{ url: 'https://novastack.example.com/news-1', title: 'Update', snippet: 'NovaStack updated SLA terms.', provider: 'tavily' }]
            };
          }
        },
        robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
        fetchFn: async (url) => ({
          statusCode: 200,
          finalUrl: url,
          contentType: 'text/html',
          body: '<html><head><title>Update</title></head><body><article><p>NovaStack announced updated enterprise SLA guarantees across global regions.</p></article></body></html>'
        })
      });
      assert.deepEqual(seenResponseFormats[1], { type: 'json_object' });
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 12. Unsupported JSON mode handling
  it('12. retries same model once without response_format when model rejects json_object (HTTP 400)', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    const calls = [];

    try {
      client.chat.completions.create = async (params) => {
        calls.push({ model: params.model, hasResponseFormat: Boolean(params.response_format) });
        if (calls.length === 1) {
          const err = new Error('Model does not support response_format json_object');
          err.status = 400;
          throw err;
        }
        return {
          model: params.model,
          choices: [{ finish_reason: 'stop', message: { content: '{"events":[]}' } }],
          usage: { total_tokens: 90 }
        };
      };

      const res = await llmService.generateCompletion({
        userMessage: 'Extract events',
        responseFormat: { type: 'json_object' }
      });

      assert.equal(res.ok, true);
      assert.equal(res.jsonModeRequested, true);
      assert.equal(res.jsonModeUsed, false);
      assert.equal(res.jsonModeFallbackUsed, true);
      assert.deepEqual(calls, [
        { model: 'openai/gpt-oss-120b', hasResponseFormat: true },
        { model: 'openai/gpt-oss-120b', hasResponseFormat: false }
      ]);
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 13. Groq empty response handling
  it('13. handles empty Groq completion content cleanly by triggering fallback and reporting extraction_failed when unusable', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    const modelsTried = [];

    try {
      client.chat.completions.create = async (params) => {
        modelsTried.push(params.model);
        return {
          model: params.model,
          choices: [{ finish_reason: 'length', message: { content: '   ', reasoning: 'ran out of tokens' } }]
        };
      };

      const res = await liveResearchService.researchCompetitor({
        competitorId: 'novastack',
        provider: {
          name: 'tavily',
          async search({ query }) {
            if (!query.includes('product launch')) return { status: 'ok', results: [] };
            return {
              status: 'ok',
              results: [{ url: 'https://novastack.example.com/news-1', title: 'Update', snippet: 'NovaStack launched updates.', provider: 'tavily' }]
            };
          }
        },
        robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
        fetchFn: async (url) => ({
          statusCode: 200,
          finalUrl: url,
          contentType: 'text/html',
          body: '<html><head><title>Update</title></head><body><article><p>NovaStack launched updates across enterprise API gateways.</p></article></body></html>'
        })
      });

      assert.deepEqual(modelsTried, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
      assert.equal(res.status, 'extraction_failed');
      assert.equal(res.newEventsIndexed, 0);
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 14 & 15. Accurate `extraction_failed` status & Safe ResearchRun diagnostic persistence
  it('14 & 15. marks usable-source malformed output as extraction_failed and persists safe diagnostics without raw LLM text', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const secretSentinel = 'SECRET_RAW_CONTENT_MUST_NOT_BE_STORED_XYZ';

    const res = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider: {
        name: 'tavily',
        async search({ query }) {
          if (!query.includes('product launch')) return { status: 'ok', results: [] };
          return {
            status: 'ok',
            results: [{ url: 'https://novastack.example.com/news-1', title: 'News', snippet: 'NovaStack announcement snippet.', provider: 'tavily' }]
          };
        }
      },
      robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
      fetchFn: async (url) => ({
        statusCode: 200,
        finalUrl: url,
        contentType: 'text/html',
        body: '<html><head><title>News</title></head><body><article><p>NovaStack released verified enterprise telemetry features in 2026.</p></article></body></html>'
      }),
      llmFn: async () => ({
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        model: 'openai/gpt-oss-120b',
        finishReason: 'length',
        jsonModeRequested: true,
        jsonModeUsed: true,
        content: `{"events":[{"title":"Cut off mid string ${secretSentinel}`
      })
    });

    assert.equal(res.status, 'extraction_failed');
    assert.ok(res.extractionDiagnostics);
    assert.equal(res.extractionDiagnostics.llmFinishReason, 'length');
    assert.equal(res.extractionDiagnostics.parserErrorCategory, 'truncated_no_complete_objects');
    assert.equal(res.extractionDiagnostics.truncationDetected, true);

    const runRows = await mockDb.researchRun.findMany({ where: { competitorId: 'novastack' } });
    assert.equal(runRows.length, 1);
    assert.equal(runRows[0].status, 'extraction_failed');
    const diag = runRows[0].diagnosticMetadata.extractionDiagnostics;
    assert.equal(diag.llmProvider, 'Groq SDK (openai/gpt-oss-120b)');
    assert.equal(diag.llmModel, 'openai/gpt-oss-120b');
    assert.equal(diag.llmFinishReason, 'length');
    assert.equal(diag.jsonModeRequested, true);
    assert.equal(diag.parserErrorCategory, 'truncated_no_complete_objects');
    assert.equal(diag.recoveredObjectCount, 0);
    assert.equal(diag.validatedEventCount, 0);
    assert.ok(!JSON.stringify(runRows[0]).includes(secretSentinel), 'Raw LLM content must never be persisted');
  });

  // 16. Mocked end-to-end research extraction recovering valid events into PostgreSQL
  it('16. executes end-to-end mocked research extraction recovering truncated JSON wrapper and persisting valid events', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;

    try {
      client.chat.completions.create = async (params) => {
        assert.deepEqual(params.response_format, { type: 'json_object' });
        assert.equal(params.max_tokens, 6000);
        const evt1 = JSON.stringify(sampleEvent(1));
        const badUrlEvt = JSON.stringify({ ...sampleEvent(2), sourceUrl: 'https://unlisted.example.com/fake' });
        // Simulate length-truncated JSON object wrapper with 2 closed objects + 1 trailing incomplete object
        return {
          model: 'openai/gpt-oss-120b',
          choices: [
            {
              finish_reason: 'length',
              message: {
                content: `{"events":[${evt1},${badUrlEvt},{"competitorId":"novastack","title":"Incomplete trailing`
              }
            }
          ],
          usage: { completion_tokens: 6000, completion_tokens_details: { reasoning_tokens: 1200 } }
        };
      };

      const res = await liveResearchService.researchCompetitor({
        competitorId: 'novastack',
        provider: {
          name: 'tavily',
          async search({ query }) {
            if (!query.includes('product launch')) return { status: 'ok', results: [] };
            return {
              status: 'ok',
              results: [
                {
                  url: 'https://novastack.example.com/news-1',
                  title: 'NovaStack News #1',
                  snippet: 'NovaStack released verified update #1 in Q2 2026.',
                  publishedDate: '2026-04-10',
                  provider: 'tavily'
                }
              ]
            };
          }
        },
        robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
        fetchFn: async (url) => ({
          statusCode: 200,
          finalUrl: url,
          contentType: 'text/html',
          body: '<html><head><title>NovaStack News #1</title></head><body><article><p>NovaStack released verified update #1 in Q2 2026 across all enterprise regions.</p></article></body></html>'
        })
      });

      assert.equal(res.status, 'completed');
      assert.equal(res.extractedCount, 1);
      assert.equal(res.rejectedInvalidCount, 1);
      assert.equal(res.newEventsIndexed, 1);
      assert.equal(res.extractionDiagnostics.parserStrategy, 'truncated_array_recovery');
      assert.equal(res.extractionDiagnostics.truncationDetected, true);
      assert.equal(res.extractionDiagnostics.recoveredObjectCount, 2);
      assert.equal(res.extractionDiagnostics.validatedEventCount, 1);

      const persistedEvents = await mockDb.competitiveEvent.findMany({ where: { competitorId: 'novastack' } });
      assert.equal(persistedEvents.length, 1);
      assert.equal(persistedEvents[0].title, 'NovaStack launches feature #1');
    } finally {
      client.chat.completions.create = origCreate;
    }
  });
});
