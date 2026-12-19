/**
 * CompIntel AI - Phase 7.2 Live Research Pipeline & Extraction Regression Tests
 *
 * Covers the 11 Phase 7.2 verification scenarios using deterministic mocks
 * (mocked search provider, fetchFn, robotsPolicy, Groq SDK client, and in-memory mock Prisma).
 * Does NOT make live network calls or touch production PostgreSQL / Supabase.
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { extractTextFromResponse } from '../src/utils/contentExtractor.js';
import {
  liveResearchService,
  parseExtractedEventsJson
} from '../src/services/liveResearchService.js';
import { llmService, getGroqClient } from '../src/services/llmService.js';
import { researchRepository } from '../src/repositories/researchRepository.js';
import { eventRepository } from '../src/repositories/eventRepository.js';
import { evidenceAnalystAgent } from '../src/agents/evidenceAnalystAgent.js';
import { marketIntelligenceAgent } from '../src/agents/marketIntelligenceAgent.js';
import { multiAgentStrategyAgent } from '../src/agents/strategyAgentCoordinator.js';
import { intelligenceOrchestrator } from '../src/agents/intelligenceOrchestrator.js';
import { setPrismaClientForTest } from '../src/db/prismaClient.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

describe('Phase 7.2 Live Research Pipeline & Extraction Tests', () => {
  const savedEnv = { ...process.env };
  let mockDb;

  before(() => {
    process.env.NODE_ENV = 'test';
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_MODEL;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;
    delete process.env.HINDSIGHT_API_KEY;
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
    delete process.env.RESEARCH_MAX_PAGES_FETCH;
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  // 1. Successful HTML page extraction
  it('1. extracts clean main/article text while stripping header/nav/footer boilerplate', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Amul Dairy Expands Cold-Chain Network in 2026</title>
          <meta name="description" content="Amul opens three automated dairy processing facilities." />
          <meta property="article:published_time" content="2026-04-12T08:30:00Z" />
        </head>
        <body>
          <header><div class="menu">${'Top Menu Navigation Item '.repeat(120)}</div></header>
          <nav><ul><li>Home</li><li>About</li></ul></nav>
          <form><input type="text" value="Search" /></form>
          <main>
            <article>
              <h1>Amul commissions three high-capacity dairy plants</h1>
              <p>GCMMF announced that Amul commissioned three automated dairy processing plants across Gujarat and Maharashtra on April 12, 2026, adding 1.5 million liters per day of chilled milk capacity and expanding direct retail distribution.</p>
            </article>
          </main>
          <footer>Copyright 2026 News Portal</footer>
        </body>
      </html>
    `;

    const extracted = extractTextFromResponse({ body: html, contentType: 'text/html; charset=utf-8' });
    assert.equal(extracted.title, 'Amul Dairy Expands Cold-Chain Network in 2026');
    assert.equal(extracted.publishedDate, '2026-04-12');
    assert.equal(extracted.noindex, false);
    assert.ok(extracted.text.includes('Amul commissioned three automated dairy processing plants'));
    assert.ok(!extracted.text.includes('Top Menu Navigation Item'));
    assert.ok(!extracted.text.includes('Copyright 2026 News Portal'));
  });

  // 2. Empty or malformed page rejection with a clear reason
  it('2. rejects empty, script-only, or non-HTML pages cleanly without fabricating events', async () => {
    const emptyRes = extractTextFromResponse({ body: '   \n\t  ', contentType: 'text/html' });
    assert.equal(emptyRes.text, '');

    const scriptOnlyRes = extractTextFromResponse({
      body: '<html><body><script>window.__INIT__ = { huge: "payload" };</script><header>Nav</header></body></html>',
      contentType: 'text/html'
    });
    assert.equal(scriptOnlyRes.text, '');

    process.env.GROQ_API_KEY = 'test-groq-key';
    const provider = {
      name: 'tavily',
      async search({ query }) {
        if (!query.includes('product launch')) return { status: 'ok', results: [] };
        return {
          status: 'ok',
          results: [
            {
              url: 'https://example.com/empty-page',
              title: 'Empty Shell Page',
              snippet: 'Short teaser without factual event details.',
              publishedDate: null,
              provider: 'tavily'
            }
          ]
        };
      }
    };

    const result = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider,
      robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
      fetchFn: async () => ({
        statusCode: 200,
        finalUrl: 'https://example.com/empty-page',
        contentType: 'text/html',
        body: '<html><body><script>console.log("app")</script></body></html>'
      }),
      llmFn: async () => ({
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        content: '[]'
      })
    });

    assert.equal(result.sourcesFetched, 0);
    assert.equal(result.pagesInaccessible, 1);
    assert.equal(result.newEventsIndexed, 0);
    const savedSources = await mockDb.researchSource.findMany({ where: { competitorId: 'novastack' } });
    assert.equal(savedSources.length, 1);
    assert.equal(savedSources[0].accessStatus, 'snippet_only');
    assert.equal(savedSources[0].evidenceQuality, 'snippet_only');
  });

  // 3. Robots-blocked URL handling (and scanning past blocked early URLs)
  it('3. skips robots-blocked URLs and continues scanning past initial maxPagesFetch slice', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    process.env.RESEARCH_MAX_PAGES_FETCH = '3';

    // 4 robots-blocked URLs followed by 2 allowed URLs (total 6 > maxPagesFetch=3)
    const discoveredItems = [
      { url: 'https://blocked1.example.com/a', title: 'Blocked 1', snippet: 'Blocked 1 snippet', provider: 'tavily' },
      { url: 'https://blocked2.example.com/b', title: 'Blocked 2', snippet: 'Blocked 2 snippet', provider: 'tavily' },
      { url: 'https://blocked3.example.com/c', title: 'Blocked 3', snippet: 'Blocked 3 snippet', provider: 'tavily' },
      { url: 'https://blocked4.example.com/d', title: 'Blocked 4', snippet: 'Blocked 4 snippet', provider: 'tavily' },
      { url: 'https://allowed1.example.com/news', title: 'NovaStack EU Launch', snippet: 'NovaStack launched EU cloud regions.', publishedDate: '2026-04-01', provider: 'tavily' },
      { url: 'https://allowed2.example.com/pricing', title: 'NovaStack Enterprise Tier', snippet: 'NovaStack updated enterprise pricing.', publishedDate: '2026-04-05', provider: 'tavily' }
    ];

    const provider = {
      name: 'tavily',
      async search({ query }) {
        return {
          status: 'ok',
          results: query.includes('product launch') ? discoveredItems : []
        };
      }
    };

    const fetchedUrls = [];
    const result = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider,
      robotsPolicy: {
        async canFetch(url) {
          if (url.includes('blocked')) return { allowed: false, status: 'robots_disallowed' };
          return { allowed: true, status: 'allowed' };
        }
      },
      fetchFn: async (url) => {
        fetchedUrls.push(url);
        return {
          statusCode: 200,
          finalUrl: url,
          contentType: 'text/html',
          body: `<html><head><title>Article for ${url}</title></head><body><article><p>NovaStack released its verifiable expansion update in April 2026 at ${url} with enterprise SLA guarantees and regional compliance support.</p></article></body></html>`
        };
      },
      llmFn: async () => ({
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        content: JSON.stringify([
          {
            title: 'NovaStack launches European sovereign cloud regions',
            description: 'NovaStack released enterprise SLA guarantees and regional compliance support in April 2026.',
            category: 'Product',
            severity: 'HIGH',
            eventDate: '2026-04-01',
            sourceUrl: 'https://allowed1.example.com/news',
            evidenceExcerpt: 'NovaStack released its verifiable expansion update in April 2026'
          }
        ])
      })
    });

    assert.equal(result.sourcesDiscovered, 6);
    assert.equal(result.sourcesBlockedByRobots, 4);
    assert.equal(result.pagesAttempted, 2);
    assert.equal(result.pagesFetched, 2);
    assert.deepEqual(fetchedUrls, [
      'https://allowed1.example.com/news',
      'https://allowed2.example.com/pricing'
    ]);
    assert.equal(result.newEventsIndexed, 1);
  });

  // 4. Inaccessible URL handling
  it('4. tracks inaccessible URLs truthfully without claiming full-page evidence', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';

    const provider = {
      name: 'tavily',
      async search({ query }) {
        if (!query.includes('product launch')) return { status: 'ok', results: [] };
        return {
          status: 'ok',
          results: [
            {
              url: 'https://paywalled.example.com/report',
              title: 'NovaStack Market Brief',
              snippet: 'Brief search snippet only.',
              publishedDate: '2026-03-20',
              provider: 'tavily'
            }
          ]
        };
      }
    };

    const result = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider,
      robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
      fetchFn: async () => ({
        statusCode: 403,
        finalUrl: 'https://paywalled.example.com/report',
        contentType: 'text/html',
        body: 'Forbidden'
      }),
      llmFn: async () => ({
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        content: '[]'
      })
    });

    assert.equal(result.pagesAttempted, 1);
    assert.equal(result.pagesFetched, 0);
    assert.equal(result.pagesInaccessible, 1);
    assert.equal(result.newEventsIndexed, 0);
    const savedSources = await mockDb.researchSource.findMany({ where: { competitorId: 'novastack' } });
    assert.equal(savedSources.length, 1);
    assert.equal(savedSources[0].accessStatus, 'snippet_only');
    assert.equal(savedSources[0].evidenceQuality, 'snippet_only');
  });

  // 5. Successful Groq structured response parsing (including >2000 char payloads & reasoning blocks)
  it('5. parses structured Groq JSON across thinking blocks/fences and preserves >2000-char web signal payloads', async () => {
    const parsedThink = parseExtractedEventsJson(
      '<think>Reasoning about [bracketed] hints...</think>\n```json\n[{"title":"Amul launches high-protein paneer","description":"Introduced nationwide","category":"Product Launch","severity":"HIGH","eventDate":"2026-03-10","sourceUrl":"https://amul.example.com/launch"}]\n```'
    );
    assert.equal(parsedThink.ok, true);
    assert.equal(parsedThink.events.length, 1);
    assert.equal(parsedThink.events[0].title, 'Amul launches high-protein paneer');

    const parsedWrapped = parseExtractedEventsJson(
      'Here is the output:\n{"events":[{"title":"Amul expands export cold chain","description":"Added refrigerated hubs","category":"Market Expansion","severity":"MEDIUM","eventDate":"2026-02-14","sourceUrl":"https://amul.example.com/export"}]}'
    );
    assert.equal(parsedWrapped.ok, true);
    assert.equal(parsedWrapped.events.length, 1);

    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    let capturedUserPrompt = '';
    let capturedMaxTokens = 0;

    try {
      client.chat.completions.create = async (params) => {
        capturedUserPrompt = params.messages[1].content;
        capturedMaxTokens = params.max_tokens;
        return {
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: '[{"title":"Verified long-context event","description":"Extracted past 2000 chars","category":"Product Launch","severity":"MEDIUM","eventDate":"2026-04-02","sourceUrl":"https://amul.example.com/long"}]'
              }
            }
          ],
          usage: { total_tokens: 420 }
        };
      };

      const markerPast2000 = 'FACTUAL_MARKER_PAST_2000_CHARS';
      const largePayload = `<untrusted_web_signals>\n${'Padding dairy production details. '.repeat(90)}${markerPast2000}\n</untrusted_web_signals>`;
      assert.ok(largePayload.length > 2500);

      const res = await llmService.generateCompletion({
        systemPrompt: 'Return strict JSON.',
        userMessage: largePayload,
        maxUserMessageLength: 28_000,
        maxTokens: 4000,
        preserveStructuredTags: true
      });

      assert.equal(res.ok, true);
      assert.equal(res.finishReason, 'stop');
      assert.equal(capturedMaxTokens, 4000);
      assert.ok(capturedUserPrompt.includes('<untrusted_web_signals>'));
      assert.ok(capturedUserPrompt.includes(markerPast2000), 'Payload past 2000 chars must not be truncated');
      const parsedFromGroq = parseExtractedEventsJson(res.content);
      assert.equal(parsedFromGroq.ok, true);
      assert.equal(parsedFromGroq.events[0].title, 'Verified long-context event');
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  // 6. Malformed Groq response handling & empty primary fallback
  it('6. detects malformed/empty Groq responses and reports extraction_failed instead of zero-event success', async () => {
    const badJson = parseExtractedEventsJson('I could not find any [valid] events due to prose.');
    assert.equal(badJson.ok, false);
    assert.equal(badJson.events.length, 0);

    // Empty primary completion triggers fallback model in llmService
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;
    const modelsCalled = [];
    try {
      client.chat.completions.create = async (params) => {
        modelsCalled.push(params.model);
        if (modelsCalled.length === 1) {
          return { choices: [{ finish_reason: 'length', message: { content: '   ' } }] };
        }
        return { choices: [{ finish_reason: 'stop', message: { content: '[]' } }] };
      };
      const llmRes = await llmService.generateCompletion({
        userMessage: 'Extract JSON',
        preserveStructuredTags: true
      });
      assert.equal(llmRes.ok, true);
      assert.deepEqual(modelsCalled, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
    } finally {
      client.chat.completions.create = origCreate;
    }

    // Fallback response inside liveResearchService marks status === 'extraction_failed'
    const provider = {
      name: 'tavily',
      async search({ query }) {
        if (!query.includes('product launch')) return { status: 'ok', results: [] };
        return {
          status: 'ok',
          results: [
            {
              url: 'https://news.example.com/novastack-update',
              title: 'NovaStack Update',
              snippet: 'NovaStack announced an update.',
              publishedDate: '2026-04-02',
              provider: 'tavily'
            }
          ]
        };
      }
    };

    const extractionFailed = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider,
      robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
      fetchFn: async (url) => ({
        statusCode: 200,
        finalUrl: url,
        contentType: 'text/html',
        body: '<html><head><title>NovaStack Update</title></head><body><article><p>NovaStack announced significant regional infrastructure updates in 2026 with verified customer case studies.</p></article></body></html>'
      }),
      llmFn: async () => ({
        ok: false,
        isFallback: true,
        provider: 'CompIntel Local Fallback (Groq Error)',
        content: '### CompIntel Local Fallback\nNo live AI synthesis available.'
      })
    });

    assert.equal(extractionFailed.status, 'extraction_failed');
    assert.equal(extractionFailed.pagesFetched, 1);
    assert.equal(extractionFailed.newEventsIndexed, 0);
  });

  // 7. Research source persistence
  it('7. persists discovered ResearchSource records linked to competitor and researchRun', async () => {
    const run = await researchRepository.createRun({
      competitorId: 'novastack',
      status: 'running',
      provider: 'tavily',
      topic: 'Pricing',
      queriesExecuted: ['NovaStack pricing changes']
    });

    const savedSources = await researchRepository.persistDiscoveredSources({
      competitorId: 'novastack',
      researchRunId: run.id,
      sources: [
        {
          url: 'https://novastack.example.com/pricing?utm_source=tavily',
          title: 'NovaStack 2026 Pricing',
          publicationDate: '2026-03-15',
          accessStatus: 'fetched',
          evidenceQuality: 'full_page',
          robotsPolicyStatus: 'allowed',
          provenanceMetadata: { extractedChars: 1850 }
        }
      ]
    });

    assert.equal(savedSources.length, 1);
    assert.equal(savedSources[0].competitorId, 'novastack');
    assert.equal(savedSources[0].researchRunId, run.id);
    assert.equal(savedSources[0].normalizedUrl, 'https://novastack.example.com/pricing');
    assert.equal(savedSources[0].evidenceQuality, 'full_page');

    const persistedRows = await mockDb.researchSource.findMany({ where: { competitorId: 'novastack' } });
    assert.equal(persistedRows.length, 1);
  });

  // 8. Competitor event persistence
  it('8. persists CompetitiveEvent linked to ResearchSource and upgrades snippet_only -> full_page', async () => {
    const initial = await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: 'novastack',
        title: 'NovaStack launches AI Gateway',
        description: 'NovaStack launched an enterprise AI gateway.',
        category: 'Product Launch',
        severity: 'HIGH',
        eventDate: '2026-04-10',
        evidenceQuality: 'snippet_only',
        extractionStatus: 'llm_verified',
        sourceUrl: 'https://novastack.example.com/ai-gateway',
        sourceTitle: 'AI Gateway Announcement'
      }
    });

    assert.equal(initial.evidenceQuality, 'snippet_only');
    assert.ok(initial.sourceId);

    const upgraded = await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: 'novastack',
        title: 'NovaStack launches AI Gateway',
        description: 'NovaStack launched an enterprise AI gateway with SOC2 compliance and private VPC routing.',
        category: 'Product Launch',
        severity: 'HIGH',
        eventDate: '2026-04-10',
        evidenceQuality: 'full_page',
        extractionStatus: 'llm_verified',
        sourceUrl: 'https://novastack.example.com/ai-gateway',
        sourceTitle: 'AI Gateway Full Release'
      }
    });

    assert.equal(upgraded.id, initial.id);
    assert.equal(upgraded.evidenceQuality, 'full_page');
    const persistedEvents = await mockDb.competitiveEvent.findMany({ where: { competitorId: 'novastack' } });
    assert.equal(persistedEvents.length, 1);
  });

  // 9. Database transaction failure handling
  it('9. propagates transaction errors cleanly without leaving half-written events', async () => {
    const failingPrisma = {
      async $transaction(fn) {
        const tx = {
          researchSource: {
            async findUnique() { return null; },
            async upsert() { return { id: 'src-temp', evidenceQuality: 'full_page' }; }
          },
          competitiveEvent: {
            async findFirst() { return null; },
            async findUnique() { return null; },
            async create() {
              const err = new Error('Simulated PostgreSQL write failure');
              err.code = 'P1001';
              throw err;
            }
          }
        };
        return fn(tx);
      }
    };

    setPrismaClientForTest(failingPrisma);
    await assert.rejects(
      () => eventRepository.createOrUpgradeEventWithSourceTx({
        eventData: {
          competitorId: 'novastack',
          title: 'Failing Transaction Event',
          description: 'Should fail cleanly inside transaction.',
          category: 'Product Launch',
          severity: 'MEDIUM',
          sourceUrl: 'https://novastack.example.com/tx-fail'
        }
      }),
      (err) => err.statusCode === 503 || /database/i.test(err.message)
    );
  });

  // 10. Downstream agent behavior with zero evidence
  it('10. marks EvidenceAnalystAgent, MarketIntelligenceAgent, and StrategyAgent as skipped when findings are empty', async () => {
    const competitor = { id: 'novastack', name: 'NovaStack', slug: 'novastack' };

    const evidenceRes = await evidenceAnalystAgent.execute({
      competitor,
      findings: [],
      analysisObjective: 'Evaluate recent developments',
      analysisRunId: 'run-zero-1'
    });
    assert.equal(evidenceRes.status, 'skipped');
    assert.equal(evidenceRes.output?.assessments?.length ?? 0, 0);

    const marketRes = await marketIntelligenceAgent.execute({
      competitor,
      findings: [],
      evidenceAssessment: evidenceRes.output,
      analysisObjective: 'Identify market movements',
      analysisRunId: 'run-zero-1'
    });
    assert.equal(marketRes.status, 'skipped');
    assert.equal(marketRes.output?.trends?.length ?? 0, 0);

    const strategyRes = await multiAgentStrategyAgent.execute({
      competitor,
      findings: [],
      evidenceAssessment: evidenceRes.output,
      marketIntelligence: marketRes.output,
      analysisObjective: 'Recommend strategic actions',
      analysisRunId: 'run-zero-1'
    });
    assert.equal(strategyRes.status, 'skipped');
    assert.equal(strategyRes.output?.recommendations?.length ?? 0, 0);
  });

  // 11. End-to-end mocked research-to-report pipeline
  it('11. executes end-to-end mocked research-to-report pipeline with verified facts, trends, recommendations, and persisted artifacts', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';

    const provider = {
      name: 'tavily',
      async search({ query }) {
        if (!query.includes('product launch')) return { status: 'ok', results: [] };
        return {
          status: 'ok',
          results: [
            {
              url: 'https://novastack.example.com/q2-launch',
              title: 'NovaStack Launches Serverless GPU Inference',
              snippet: 'NovaStack introduced serverless GPU inference with 30% lower per-second billing.',
              publishedDate: '2026-04-14',
              provider: 'tavily'
            }
          ]
        };
      }
    };

    const fetchFn = async (url) => ({
      statusCode: 200,
      finalUrl: url,
      contentType: 'text/html',
      body: `
        <html>
          <head>
            <title>NovaStack Launches Serverless GPU Inference</title>
            <meta property="article:published_time" content="2026-04-14T10:00:00Z" />
          </head>
          <body>
            <header>Navigation Banner</header>
            <article>
              <p>On April 14, 2026, NovaStack launched Serverless GPU Inference with automatic cold-start pooling and a 30% lower per-second pricing tier aimed at AI inference startups across North America and Europe.</p>
            </article>
          </body>
        </html>
      `
    });

    const robotsPolicy = {
      async canFetch() {
        return { allowed: true, status: 'allowed' };
      }
    };

    const researchLlmFn = async () => ({
      ok: true,
      provider: 'Groq SDK (openai/gpt-oss-120b)',
      content: JSON.stringify([
        {
          title: 'NovaStack launches Serverless GPU Inference with 30% lower pricing',
          description: 'NovaStack released Serverless GPU Inference with automatic cold-start pooling and 30% lower per-second pricing in North America and Europe.',
          category: 'Product',
          severity: 'HIGH',
          eventDate: '2026-04-14',
          sourceUrl: 'https://novastack.example.com/q2-launch',
          evidenceExcerpt: 'NovaStack launched Serverless GPU Inference with automatic cold-start pooling and a 30% lower per-second pricing tier'
        }
      ])
    });

    const evidenceLlmFn = async () => {
      const persisted = await mockDb.competitiveEvent.findMany({ where: { competitorId: 'novastack' } });
      const persistedId = persisted[0]?.id;
      return {
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        content: JSON.stringify({
          assessments: [
            {
              eventId: persistedId,
              rating: 'Strong',
              ratingRationale: 'Supported by fetched primary product launch page with explicit April 14, 2026 release details.',
              verifiedFacts: ['NovaStack launched Serverless GPU Inference on 2026-04-14 with a 30% lower per-second pricing tier.'],
              unsupportedClaims: []
            }
          ],
          contradictions: [],
          duplicatesDetected: [],
          unverifiedFlags: []
        })
      };
    };

    const marketLlmFn = async () => {
      const persisted = await mockDb.competitiveEvent.findMany({ where: { competitorId: 'novastack' } });
      const persistedId = persisted[0]?.id;
      return {
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        content: JSON.stringify({
          trends: [
            {
              title: 'Serverless AI inference price compression',
              patternType: 'pricing',
              observationStatus: 'observed_trend',
              description: 'Aggressive per-second GPU billing puts margin pressure on fixed-instance competitors.',
              supportingEventIds: [persistedId]
            }
          ],
          movements: [
            {
              category: 'Product',
              description: 'NovaStack entered serverless GPU inference with 30% lower per-second billing.',
              newState: 'Serverless GPU inference generally available with usage billing',
              occurrenceDate: '2026-04-14',
              strategicSignificance: 'High',
              whyItMatters: 'Lowers adoption friction for bursty inference workloads.',
              supportingEventIds: [persistedId]
            }
          ],
          opportunities: [
            {
              title: 'Target predictable enterprise reserved GPU budgets',
              rationale: 'Highlight cost predictability for sustained production inference workloads.',
              category: 'Pricing positioning',
              classification: 'observed_gap',
              feasibility: 'High',
              supportingEventIds: [persistedId]
            }
          ],
          threats: [
            {
              title: 'Usage-based inference price undercutting',
              rationale: '30% lower per-second pricing targets bursty AI startup customers.',
              category: 'Pricing Competition',
              severity: 'HIGH',
              potentialImpact: 'High',
              urgency: 'High',
              supportingEventIds: [persistedId]
            }
          ],
          predictiveSignals: []
        })
      };
    };

    const strategyLlmFn = async () => {
      const persisted = await mockDb.competitiveEvent.findMany({ where: { competitorId: 'novastack' } });
      const persistedId = persisted[0]?.id;
      return {
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        content: JSON.stringify({
          strengths: [
            { point: 'Rapid serverless cold-start pooling and usage billing flexibility', supportingEventIds: [persistedId] }
          ],
          weaknesses: [],
          recommendations: [
            {
              title: 'Publish transparent inference TCO comparison',
              action: 'Benchmark serverless inference unit economics and introduce usage-tier bundles.',
              rationale: 'Counters NovaStack 30% lower per-second inference pricing before customer churn.',
              priority: 'P1',
              confidence: 'Medium',
              timeframe: 'Next 30 days',
              supportingEventIds: [persistedId]
            }
          ],
          assumptions: []
        })
      };
    };

    const output = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Assess Q2 product and pricing launches',
        analysisScope: 'full',
        forceFreshResearch: true
      },
      {
        provider,
        fetchFn,
        robotsPolicy,
        researchLlmFn,
        evidenceLlmFn,
        marketLlmFn,
        strategyLlmFn,
        includeGapAnalysis: false
      }
    );

    assert.equal(output.status, 'completed');
    assert.equal(output.agentStatuses.ResearchAgent.status, 'completed');
    assert.equal(output.agentStatuses.EvidenceAnalystAgent.status, 'completed');
    assert.equal(output.agentStatuses.MarketIntelligenceAgent.status, 'completed');
    assert.equal(output.agentStatuses.StrategyAgent.status, 'completed');

    const persistedSources = await mockDb.researchSource.findMany({ where: { competitorId: 'novastack' } });
    const persistedEvents = await mockDb.competitiveEvent.findMany({ where: { competitorId: 'novastack' } });
    const persistedMovements = await mockDb.competitorMovement.findMany({ where: { competitorId: 'novastack' } });

    assert.equal(persistedSources.length, 1);
    assert.equal(persistedEvents.length, 1);
    assert.ok(output.report.verifiedObservations.length >= 1);
    assert.ok(output.report.marketTrends.length >= 1);
    assert.ok(output.report.strategicRecommendations.length >= 1);
    assert.ok(output.report.evidenceReferences.length >= 1);
    assert.ok(persistedMovements.length >= 1);
  });
});
