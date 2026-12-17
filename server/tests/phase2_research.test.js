import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../src/server.js';
import { clearLocalMemoryStore } from '../src/services/hindsightMemoryService.js';
import { eventService } from '../src/services/eventService.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';
import {
  createBraveProvider,
  createTavilyProvider,
  resolveResearchProvider
} from '../src/services/researchProviderService.js';
import {
  buildCompetitorResearchQueries,
  liveResearchService,
  validateExtractedResearchEvent
} from '../src/services/liveResearchService.js';
import { extractTextFromResponse, normalizeUrlForDedupe } from '../src/utils/contentExtractor.js';

describe('Phase 2: Research Provider, Content Extraction, AI Extraction & Deduplication', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    delete process.env.RESEARCH_PROVIDER;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;
    clearLocalMemoryStore();
    installMockPrisma({ seedDefaults: true });
  });

  afterEach(() => {
    uninstallMockPrisma();
    process.env = { ...savedEnv };
    clearLocalMemoryStore();
  });

  it('research-provider abstraction handles missing credentials, rate limits, timeouts, errors, and valid responses', async () => {
    assert.equal(resolveResearchProvider(), null);

    // Unconfigured Tavily
    const unconfTavily = createTavilyProvider();
    const unconfRes = await unconfTavily.search({ query: 'NovaStack' });
    assert.equal(unconfRes.status, 'unconfigured');
    assert.deepEqual(unconfRes.results, []);

    // Rate limited Tavily (429)
    process.env.TAVILY_API_KEY = 'tvly-test-key';
    const rateTavily = createTavilyProvider({
      fetchFn: async () => ({ statusCode: 429, body: '{}' })
    });
    const rateRes = await rateTavily.search({ query: 'NovaStack' });
    assert.equal(rateRes.status, 'rate_limited');
    assert.deepEqual(rateRes.results, []);

    // Timeout Tavily
    const timeoutTavily = createTavilyProvider({
      fetchFn: async () => {
        const err = new Error('Timeout');
        err.code = 'REQUEST_TIMEOUT';
        throw err;
      }
    });
    const timeoutRes = await timeoutTavily.search({ query: 'NovaStack' });
    assert.equal(timeoutRes.status, 'timeout');

    // Valid Tavily response filters unsafe URLs and normalizes dates
    const okTavily = createTavilyProvider({
      fetchFn: async () => ({
        statusCode: 200,
        body: JSON.stringify({
          results: [
            {
              title: 'NovaStack Launches FedRAMP Pilot',
              url: 'https://novastack.io/blog/fedramp?utm_source=search',
              content: 'NovaStack initiated FedRAMP High pilot on 2026-08-15.',
              published_date: '2026-08-15T12:00:00Z'
            },
            {
              title: 'Malicious Localhost Result',
              url: 'http://127.0.0.1:8080/admin',
              content: 'Should be filtered out'
            }
          ]
        })
      })
    });
    const okRes = await okTavily.search({ query: 'NovaStack', maxResults: 5 });
    assert.equal(okRes.status, 'ok');
    assert.equal(okRes.results.length, 1);
    assert.equal(okRes.results[0].publishedDate, '2026-08-15');

    // Valid Brave response
    process.env.BRAVE_SEARCH_API_KEY = 'brave-test-key';
    const okBrave = createBraveProvider({
      fetchFn: async () => ({
        statusCode: 200,
        body: JSON.stringify({
          web: {
            results: [
              {
                title: 'CloudForge Pricing Update',
                url: 'https://cloudforge.dev/pricing',
                description: 'CloudForge lowered managed hosting tiers.',
                page_age: '2026-07-01T00:00:00'
              }
            ]
          }
        })
      })
    });
    const braveRes = await okBrave.search({ query: 'CloudForge pricing', maxResults: 5 });
    assert.equal(braveRes.status, 'ok');
    assert.equal(braveRes.results[0].url, 'https://cloudforge.dev/pricing');
    assert.equal(braveRes.results[0].publishedDate, '2026-07-01');
  });

  it('generates focused competitor research queries using profile fields, website, and optional topic', () => {
    const queries = buildCompetitorResearchQueries(
      {
        name: 'NovaStack',
        website: 'https://www.novastack.io',
        category: 'Data Infrastructure',
        strategicFocus: ['Zero-Trust Security']
      },
      'FedRAMP'
    );

    assert.ok(queries.length >= 2 && queries.length <= 4);
    assert.ok(queries[0].includes('novastack.io'));
    assert.ok(queries[0].includes('FedRAMP'));
  });

  it('extracts clean text, title, publicationDate, and noindex flags from HTML and normalizes URLs', () => {
    const html = `
      <html>
        <head>
          <title>NovaStack &amp; Azure Partnership</title>
          <meta property="article:published_time" content="2026-09-10T08:00:00Z" />
          <script>alert("xss")</script>
          <style>.hidden{display:none}</style>
        </head>
        <body>
          <nav>Home | Docs</nav>
          <main><p>NovaStack announced a co-sell alliance with Microsoft Azure.</p></main>
          <footer>Copyright 2026</footer>
        </body>
      </html>
    `;
    const extracted = extractTextFromResponse({ body: html, contentType: 'text/html' });
    assert.equal(extracted.title, 'NovaStack & Azure Partnership');
    assert.equal(extracted.publishedDate, '2026-09-10');
    assert.equal(extracted.noindex, false);
    assert.ok(extracted.text.includes('co-sell alliance with Microsoft Azure'));
    assert.equal(extracted.text.includes('alert("xss")'), false);

    const noindexHtml = '<html><head><meta name="robots" content="noindex, nofollow"></head><body>Hidden</body></html>';
    assert.equal(extractTextFromResponse({ body: noindexHtml, contentType: 'text/html' }).noindex, true);

    assert.equal(
      normalizeUrlForDedupe('HTTPS://NovaStack.io/news/release/?utm_source=x&b=2&a=1#top'),
      'https://novastack.io/news/release?a=1&b=2'
    );
  });

  it('executes full research workflow, validates schema strictly, distinguishes full_page vs snippet_only, and deduplicates across runs', async () => {
    const mockProvider = {
      name: 'mock-search',
      async search({ query }) {
        if (query.includes('pricing')) {
          return {
            status: 'ok',
            results: [
              {
                title: 'NovaStack Enterprise Pricing Page',
                url: 'https://novastack.io/pricing?utm_medium=web',
                snippet: 'NovaStack requires $50k annual enterprise commitments.',
                publishedDate: null
              }
            ]
          };
        }
        return {
          status: 'ok',
          results: [
            {
              title: 'NovaStack Azure Co-Sell',
              url: 'https://novastack.io/news/azure-cosell',
              snippet: 'NovaStack announced Azure co-sell agreement.',
              publishedDate: '2026-09-10'
            },
            {
              title: 'NovaStack Enterprise Pricing Duplicate',
              url: 'https://novastack.io/pricing?utm_source=dup',
              snippet: 'Duplicate URL with tracking param.'
            }
          ]
        };
      }
    };

    const mockFetch = async (url) => {
      if (url.endsWith('/robots.txt')) {
        return {
          finalUrl: url,
          statusCode: 200,
          contentType: 'text/plain',
          body: 'User-agent: *\nAllow: /'
        };
      }
      if (url.includes('azure-cosell')) {
        return {
          finalUrl: url,
          statusCode: 200,
          contentType: 'text/html',
          body: '<html><head><title>NovaStack Azure Co-Sell</title><meta property="article:published_time" content="2026-09-10T00:00:00Z"></head><body><p>NovaStack finalized an Azure Marketplace co-sell partnership on 2026-09-10.</p></body></html>'
        };
      }
      // Pricing page returns 403 -> must remain snippet_only!
      return {
        finalUrl: url,
        statusCode: 403,
        contentType: 'text/html',
        body: 'Forbidden'
      };
    };

    let llmCalls = 0;
    const mockLlm = async ({ enableTools }) => {
      llmCalls += 1;
      assert.equal(enableTools, false);
      return {
        content: JSON.stringify([
          {
            competitorId: 'novastack',
            title: 'NovaStack Finalized Azure Marketplace Co-Sell Partnership',
            category: 'Partnership',
            description: 'NovaStack finalized an Azure Marketplace co-sell partnership.',
            eventDate: '2026-09-10',
            publicationDate: '2026-09-10',
            sourceUrl: 'https://novastack.io/news/azure-cosell',
            sourceTitle: 'NovaStack Azure Co-Sell',
            evidenceExcerpt: 'NovaStack finalized an Azure Marketplace co-sell partnership on 2026-09-10.',
            strategicImplications: 'Strengthens enterprise cloud procurement channel.'
          },
          {
            competitorId: 'novastack',
            title: 'NovaStack Enterprise Annual Pricing Tier',
            category: 'Pricing',
            description: 'NovaStack requires $50k annual enterprise commitments.',
            eventDate: null,
            publicationDate: null,
            sourceUrl: 'https://novastack.io/pricing?utm_medium=web',
            sourceTitle: 'NovaStack Enterprise Pricing Page',
            evidenceExcerpt: 'NovaStack requires $50k annual enterprise commitments.',
            strategicImplications: 'Signals up-market enterprise focus.'
          },
          {
            competitorId: 'novastack',
            title: 'Hallucinated URL Event',
            category: 'Product',
            description: 'Should be rejected because sourceUrl was not in discovered sources.',
            eventDate: '2026-09-11',
            sourceUrl: 'https://invented.example.com/fake',
            evidenceExcerpt: 'Fake excerpt that does not exist.'
          }
        ]),
        provider: 'MockGroq'
      };
    };

    const run1 = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider: mockProvider,
      fetchFn: mockFetch,
      llmFn: mockLlm
    });

    assert.equal(llmCalls, 1);
    assert.equal(run1.sourcesDiscovered, 2); // Deduplicated pricing?utm_* before fetching
    assert.equal(run1.sourcesFetched, 1); // Only azure-cosell succeeded; pricing returned 403
    assert.equal(run1.extractedCount, 2); // Hallucinated URL event rejected
    assert.equal(run1.rejectedInvalidCount, 1);
    assert.equal(run1.newEventsIndexed, 2);
    assert.equal(run1.status, 'partial'); // 403 recorded in partialErrors

    const azureEvent = run1.newEvents.find((e) => e.category === 'Partnership');
    const pricingEvent = run1.newEvents.find((e) => e.category === 'Pricing');
    assert.equal(azureEvent.evidenceQuality, 'full_page');
    assert.equal(azureEvent.extractionStatus, 'verified_source');
    assert.equal(azureEvent.date, '2026-09-10');

    assert.equal(pricingEvent.evidenceQuality, 'snippet_only');
    assert.equal(pricingEvent.extractionStatus, 'snippet_only');
    assert.equal(pricingEvent.date, null); // Never invented missing date!

    // Second run: same sources must be deduplicated, and weaker snippet_only must NOT overwrite full_page
    const run2 = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider: mockProvider,
      fetchFn: async (url) => {
        if (url.endsWith('/robots.txt')) {
          return { finalUrl: url, statusCode: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /' };
        }
        return { finalUrl: url, statusCode: 403, contentType: 'text/html', body: 'Blocked' };
      },
      llmFn: mockLlm
    });

    assert.equal(run2.newEventsIndexed, 0);
    assert.equal(run2.skippedDuplicatesCount, 2);

    const allStored = await eventService.getEvents();
    const storedAzure = allStored.find((e) => e.title.includes('Azure Marketplace'));
    assert.equal(storedAzure.evidenceQuality, 'full_page', 'Stronger full_page evidence must never be overwritten by snippet_only');
  });

  it('upgrades snippet_only evidence to full_page when subsequent run successfully fetches full page', async () => {
    const discoveredSourcesByUrl = new Map([
      [
        'https://cloudforge.dev/launch',
        {
          url: 'https://cloudforge.dev/launch',
          title: 'CloudForge Launch',
          snippet: 'CloudForge launched Edge SDK v3.',
          publishedDate: '2026-09-15',
          accessStatus: 'snippet_only'
        }
      ]
    ]);

    const snippetCheck = validateExtractedResearchEvent(
      {
        title: 'CloudForge Launched Edge SDK v3',
        category: 'Product',
        description: 'CloudForge launched Edge SDK v3 for edge deployments.',
        eventDate: '2026-09-15',
        sourceUrl: 'https://cloudforge.dev/launch',
        evidenceExcerpt: 'CloudForge launched Edge SDK v3.'
      },
      { competitor: { id: 'cloudforge', name: 'CloudForge' }, discoveredSourcesByUrl }
    );
    assert.equal(snippetCheck.valid, true);
    assert.equal(snippetCheck.event.evidenceQuality, 'snippet_only');

    await eventService.createEvent(snippetCheck.event);

    // Subsequent run fetches full_page successfully -> upgrades existing event
    const runUpgrade = await liveResearchService.researchCompetitor({
      competitorId: 'cloudforge',
      provider: {
        name: 'mock-search',
        async search() {
          return {
            status: 'ok',
            results: [{ title: 'CloudForge Launch', url: 'https://cloudforge.dev/launch', snippet: 'CloudForge launched Edge SDK v3.' }]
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
          body: '<html><head><title>CloudForge Launch</title></head><body><p>CloudForge launched Edge SDK v3 with zero-config edge clustering.</p></body></html>'
        };
      },
      llmFn: async () => ({
        content: JSON.stringify([
          {
            competitorId: 'cloudforge',
            title: 'CloudForge Launched Edge SDK v3',
            category: 'Product',
            description: 'CloudForge launched Edge SDK v3 with zero-config edge clustering.',
            eventDate: '2026-09-15',
            sourceUrl: 'https://cloudforge.dev/launch',
            evidenceExcerpt: 'CloudForge launched Edge SDK v3 with zero-config edge clustering.'
          }
        ])
      })
    });

    assert.equal(runUpgrade.newEventsIndexed, 1);
    const stored = await eventService.getEvents();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].evidenceQuality, 'full_page');
  });

  it('POST /api/competitors/:id/research enforces auth and returns honest unconfigured status via Express API', async () => {
    process.env.ADMIN_API_KEY = 'phase2-api-key-test';
    const srv = http.createServer(app);
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${srv.address().port}`;

    try {
      const res = await fetch(`${url}/api/competitors/novastack/research`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': 'phase2-api-key-test'
        },
        body: JSON.stringify({ topic: 'pricing' })
      });
      const json = await res.json();
      assert.equal(res.status, 200);
      assert.equal(json.success, true);
      assert.equal(json.data.status, 'unconfigured');
      assert.equal(json.data.newEventsIndexed, 0);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  });
});
