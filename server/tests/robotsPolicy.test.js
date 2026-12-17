import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  createRobotsPolicyService,
  evaluateRobotsRules,
  isMalformedRobotsTxt,
  parseRobotsTxt
} from '../src/services/robotsPolicyService.js';
import { safeFetchExternalUrl } from '../src/services/safeFetchService.js';
import { liveResearchService } from '../src/services/liveResearchService.js';
import { clearLocalMemoryStore } from '../src/services/hindsightMemoryService.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

function createMockTransport(handler) {
  const calls = [];
  const requestImpl = (options, onResponse) => {
    calls.push(options);
    const req = new EventEmitter();
    req.destroyed = false;
    req.write = () => {};
    req.destroy = () => {
      req.destroyed = true;
    };
    req.end = () => {
      queueMicrotask(async () => {
        if (req.destroyed) return;
        const spec = await handler(options);
        if (spec?.emitError) {
          req.emit('error', new Error(spec.emitError));
          return;
        }
        const res = new EventEmitter();
        res.statusCode = spec.statusCode ?? 200;
        res.headers = spec.headers ?? { 'content-type': 'text/plain; charset=utf-8' };
        res.resume = () => {};
        res.destroy = () => {
          req.destroyed = true;
        };
        onResponse(res);
        if (spec.body !== undefined) {
          res.emit('data', Buffer.from(spec.body));
        }
        res.emit('end');
      });
    };
    return req;
  };
  requestImpl.calls = calls;
  return requestImpl;
}

describe('Phase 2.1: robots.txt Compliance & Research Hardening', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    clearLocalMemoryStore();
    installMockPrisma({ seedDefaults: true });
  });

  afterEach(() => {
    uninstallMockPrisma();
    process.env = { ...savedEnv };
    clearLocalMemoryStore();
  });

  it('parses User-agent, Allow, Disallow, wildcards, and $ end-anchor rules accurately', () => {
    const raw = `
      # Global rules
      User-agent: *
      Disallow: /private/
      Disallow: /*.pdf$
      Allow: /private/public-report$
      Allow: /blog/*

      # Specific bot group overrides *
      User-agent: CompIntel-AI-Research
      Disallow: /restricted/
      Allow: /restricted/open
    `;

    const groups = parseRobotsTxt(raw);

    // Specific agent group takes precedence over *
    assert.equal(evaluateRobotsRules(groups, '/restricted/secret').allowed, false);
    assert.equal(evaluateRobotsRules(groups, '/restricted/open').allowed, true);
    assert.equal(evaluateRobotsRules(groups, '/private/anything').allowed, true);

    // Wildcard * group fallback for another user-agent
    assert.equal(evaluateRobotsRules(groups, '/private/secret', 'OtherBot').allowed, false);
    assert.equal(evaluateRobotsRules(groups, '/private/public-report', 'OtherBot').allowed, true);
    assert.equal(evaluateRobotsRules(groups, '/private/public-report/extra', 'OtherBot').allowed, false);
    assert.equal(evaluateRobotsRules(groups, '/docs/whitepaper.pdf', 'OtherBot').allowed, false);
    assert.equal(evaluateRobotsRules(groups, '/docs/whitepaper.pdf?download=1', 'OtherBot').allowed, true);
  });

  it('caches robots.txt per origin, avoids repeated fetches, and isolates rules across origins', async () => {
    let fakeNow = 1_000_000;
    const fetchedUrls = [];

    const policy = createRobotsPolicyService({
      cacheTtlMs: 60_000,
      nowFn: () => fakeNow,
      fetchFn: async (url) => {
        fetchedUrls.push(url);
        if (url.startsWith('https://alpha.example.com')) {
          return {
            statusCode: 200,
            contentType: 'text/plain',
            body: 'User-agent: *\nDisallow: /'
          };
        }
        return {
          statusCode: 200,
          contentType: 'text/plain',
          body: 'User-agent: *\nAllow: /'
        };
      }
    });

    const a1 = await policy.canFetch('https://alpha.example.com/news');
    const a2 = await policy.canFetch('https://alpha.example.com/pricing');
    const b1 = await policy.canFetch('https://beta.example.com/news');

    assert.equal(a1.allowed, false);
    assert.equal(a2.allowed, false);
    assert.equal(a2.cacheHit, true);
    assert.equal(b1.allowed, true);
    // Only 1 robots fetch per origin
    assert.deepEqual(fetchedUrls, [
      'https://alpha.example.com/robots.txt',
      'https://beta.example.com/robots.txt'
    ]);

    // After cache expiry, origin is re-fetched
    fakeNow += 61_000;
    await policy.canFetch('https://alpha.example.com/news');
    assert.equal(fetchedUrls.length, 3);
  });

  it('handles unavailable (503/403/429), malformed, and unreachable robots.txt conservatively while allowing 404', async () => {
    assert.equal(isMalformedRobotsTxt('<!DOCTYPE html><html><body>Not robots</body></html>'), true);
    assert.equal(isMalformedRobotsTxt('User-agent: *\nDisallow: /admin'), false);
    assert.equal(isMalformedRobotsTxt(''), false);

    const policy = createRobotsPolicyService({
      fetchFn: async (url) => {
        if (url.includes('unavailable.example.com')) {
          return { statusCode: 503, contentType: 'text/plain', body: 'Service Unavailable' };
        }
        if (url.includes('forbidden.example.com')) {
          return { statusCode: 403, contentType: 'text/plain', body: 'Forbidden' };
        }
        if (url.includes('malformed.example.com')) {
          return { statusCode: 200, contentType: 'text/plain', body: '<html><body>Oops</body></html>' };
        }
        if (url.includes('unreachable.example.com')) {
          throw new Error('Network error');
        }
        if (url.includes('notfound.example.com')) {
          return { statusCode: 404, contentType: 'text/plain', body: 'Not Found' };
        }
        return { statusCode: 200, contentType: 'text/plain', body: '' };
      }
    });

    const r503 = await policy.canFetch('https://unavailable.example.com/news');
    assert.equal(r503.allowed, false);
    assert.equal(r503.policyStatus, 'unavailable');

    const r403 = await policy.canFetch('https://forbidden.example.com/news');
    assert.equal(r403.allowed, false);
    assert.equal(r403.policyStatus, 'unavailable');

    const rMalformed = await policy.canFetch('https://malformed.example.com/news');
    assert.equal(rMalformed.allowed, false);
    assert.equal(rMalformed.policyStatus, 'malformed');

    const rUnreachable = await policy.canFetch('https://unreachable.example.com/news');
    assert.equal(rUnreachable.allowed, false);
    assert.equal(rUnreachable.policyStatus, 'unreachable');

    const r404 = await policy.canFetch('https://notfound.example.com/news');
    assert.equal(r404.allowed, true);
    assert.equal(r404.policyStatus, 'not_found');
  });

  it('routes robots.txt through safeFetchExternalUrl and blocks unsafe robots.txt redirects to metadata/private IPs', async () => {
    const mockTransport = createMockTransport((opts) => {
      if (opts.hostname === 'evil-redirect.example.com') {
        return {
          statusCode: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' }
        };
      }
      return { statusCode: 200, body: 'User-agent: *\nAllow: /' };
    });

    const policy = createRobotsPolicyService({
      fetchFn: (url, opts) => safeFetchExternalUrl(url, {
        ...opts,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: mockTransport
      })
    });

    const check = await policy.canFetch('https://evil-redirect.example.com/page');
    assert.equal(check.allowed, false);
    assert.equal(check.policyStatus, 'unreachable');
    assert.equal(mockTransport.calls.length, 1);
  });

  it('integrates robots.txt in liveResearchService: never fetches disallowed URLs, retains snippets as snippet_only, and reports accurate telemetry', async () => {
    const pageFetchCalls = [];
    const robotsFetchCalls = [];

    const mockProvider = {
      name: 'mock-search',
      async search({ query }) {
        if (query.includes('pricing')) {
          return { status: 'ok', results: [] };
        }
        return {
          status: 'ok',
          results: [
            // Unsafe URL -> rejected before discovery count
            {
              title: 'Unsafe Localhost',
              url: 'http://127.0.0.1/secret',
              snippet: 'Should be rejected as unsafe'
            },
            // Robots-disallowed WITH snippet -> not fetched, snippet_only retained
            {
              title: 'NovaStack Disallowed With Snippet',
              url: 'https://novastack.io/private/pricing-memo',
              snippet: 'NovaStack adjusted enterprise SLA tiers in Q3 2026.',
              publishedDate: '2026-09-12'
            },
            // Robots-disallowed WITHOUT snippet -> not fetched, excluded from LLM
            {
              title: 'NovaStack Disallowed No Snippet',
              url: 'https://novastack.io/private/empty-note',
              snippet: ''
            },
            // Allowed and reachable -> fetched as full_page
            {
              title: 'NovaStack Public Launch',
              url: 'https://novastack.io/blog/v4-launch',
              snippet: 'NovaStack launched v4.',
              publishedDate: '2026-09-14'
            },
            // Allowed but returns 500 -> counted as inaccessible
            {
              title: 'NovaStack Broken Page',
              url: 'https://novastack.io/blog/down',
              snippet: ''
            }
          ]
        };
      }
    };

    const mockFetch = async (url) => {
      if (url.endsWith('/robots.txt')) {
        robotsFetchCalls.push(url);
        return {
          finalUrl: url,
          statusCode: 200,
          contentType: 'text/plain',
          body: 'User-agent: *\nDisallow: /private/\nAllow: /blog/'
        };
      }

      pageFetchCalls.push(url);
      if (url.includes('/blog/v4-launch')) {
        return {
          finalUrl: url,
          statusCode: 200,
          contentType: 'text/html',
          body: '<html><head><title>NovaStack v4 Launch</title></head><body><p>NovaStack launched v4 with zero-trust replication.</p></body></html>'
        };
      }
      return {
        finalUrl: url,
        statusCode: 500,
        contentType: 'text/html',
        body: 'Server Error'
      };
    };

    const mockLlm = async ({ userMessage, enableTools }) => {
      assert.equal(enableTools, false);
      // Verify disallowed page was NEVER marked as fetched
      assert.equal(userMessage.includes('"url": "https://novastack.io/private/pricing-memo"'), true);
      assert.equal(userMessage.includes('"url": "https://novastack.io/private/empty-note"'), false);

      return {
        content: JSON.stringify([
          {
            competitorId: 'novastack',
            title: 'NovaStack Adjusted Enterprise SLA Tiers',
            category: 'Pricing',
            description: 'NovaStack adjusted enterprise SLA tiers in Q3 2026.',
            eventDate: null,
            publicationDate: '2026-09-12',
            sourceUrl: 'https://novastack.io/private/pricing-memo',
            evidenceExcerpt: 'NovaStack adjusted enterprise SLA tiers in Q3 2026.',
            evidenceQuality: 'full_page' // LLM tries to claim full_page -> server must override to snippet_only!
          },
          {
            competitorId: 'novastack',
            title: 'NovaStack Launched v4',
            category: 'Product',
            description: 'NovaStack launched v4 with zero-trust replication.',
            eventDate: '2026-09-14',
            sourceUrl: 'https://novastack.io/blog/v4-launch',
            evidenceExcerpt: 'NovaStack launched v4 with zero-trust replication.'
          },
          {
            competitorId: 'novastack',
            title: 'Invalid Missing Excerpt',
            category: 'Product',
            description: 'Rejected by validation.',
            sourceUrl: 'https://novastack.io/blog/v4-launch',
            evidenceExcerpt: ''
          }
        ])
      };
    };

    const res = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider: mockProvider,
      fetchFn: mockFetch,
      llmFn: mockLlm
    });

    // Robots.txt fetched ONLY ONCE for https://novastack.io across all pages
    assert.deepEqual(robotsFetchCalls, ['https://novastack.io/robots.txt']);

    // Disallowed URLs were NEVER fetched
    assert.deepEqual(pageFetchCalls, [
      'https://novastack.io/blog/v4-launch',
      'https://novastack.io/blog/down'
    ]);

    // Truthful telemetry assertions
    assert.equal(res.sourcesRejectedUnsafe, 3); // 1 unsafe result per each of the 3 non-pricing queries
    assert.equal(res.sourcesDiscovered, 4);
    assert.equal(res.sourcesBlockedByRobots, 2);
    assert.equal(res.pagesAttempted, 2);
    assert.equal(res.sourcesFetched, 1);
    assert.equal(res.pagesFetched, 1);
    assert.equal(res.pagesInaccessible, 1);
    assert.equal(res.extractedCount, 2);
    assert.equal(res.rejectedInvalidCount, 1);
    assert.equal(res.newEventsIndexed, 2);

    // Server overrode LLM's false full_page claim on the robots-blocked snippet source
    const slaEvent = res.newEvents.find((e) => e.category === 'Pricing');
    assert.equal(slaEvent.evidenceQuality, 'snippet_only');
    assert.equal(slaEvent.extractionStatus, 'snippet_only');

    const launchEvent = res.newEvents.find((e) => e.category === 'Product');
    assert.equal(launchEvent.evidenceQuality, 'full_page');
    assert.equal(launchEvent.extractionStatus, 'verified_source');

    // Partial errors distinguish robots_disallowed from http_500
    assert.ok(res.partialErrors.some((e) => e.status === 'robots_disallowed' && e.url.includes('/private/pricing-memo')));
    assert.ok(res.partialErrors.some((e) => e.status === 'http_500' && e.url.includes('/blog/down')));
  });
});
