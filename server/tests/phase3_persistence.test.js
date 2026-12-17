import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../src/server.js';
import { setPrismaClientForTest } from '../src/db/prismaClient.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';
import { liveResearchService } from '../src/services/liveResearchService.js';
import { researchRepository } from '../src/repositories/researchRepository.js';
import { eventRepository } from '../src/repositories/eventRepository.js';
import { hindsightMemoryService, clearLocalMemoryStore } from '../src/services/hindsightMemoryService.js';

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

describe('Phase 3: Durable Persistence & Real Competitor Management Tests', () => {
  const savedEnv = { ...process.env };
  const adminKey = 'phase3-test-admin-key-67890';

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = adminKey;
    delete process.env.GROQ_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.DATABASE_URL;

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    mockDb = installMockPrisma({ seedDefaults: false });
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
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.GROQ_API_KEY;
    clearLocalMemoryStore();
    mockDb = installMockPrisma({ seedDefaults: false });
  });

  it('fails cleanly with HTTP 503 when DATABASE_URL is missing instead of fabricating in-memory records', async () => {
    setPrismaClientForTest(null);
    delete process.env.DATABASE_URL;

    const compRes = await reqJson('/api/competitors');
    assert.equal(compRes.status, 503);
    assert.equal(compRes.body.success, false);
    assert.match(compRes.body.error, /unavailable|DATABASE_URL/i);

    const evtRes = await reqJson('/api/events');
    assert.equal(evtRes.status, 503);
    assert.equal(evtRes.body.success, false);

    const healthRes = await reqJson('/api/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.body.database.status, 'unconfigured');
  });

  it('supports real Competitor CRUD (create, list, read, update, delete) with auth and validation', async () => {
    // Empty start: zero competitors, honest zeroed stats
    const emptyList = await reqJson('/api/competitors');
    assert.equal(emptyList.status, 200);
    assert.equal(emptyList.body.count, 0);
    assert.deepEqual(emptyList.body.data, []);

    const emptyStats = await reqJson('/api/stats');
    assert.equal(emptyStats.status, 200);
    assert.equal(emptyStats.body.data.totalCompetitors, 0);
    assert.equal(emptyStats.body.data.totalMemoryEvents, 0);

    // Reject unauthenticated create
    const unauthCreate = await reqJson('/api/competitors', {
      method: 'POST',
      body: JSON.stringify({ name: 'Vercel', website: 'https://vercel.com' })
    });
    assert.equal(unauthCreate.status, 401);

    // Reject unsafe javascript: website scheme
    const badWebsite = await reqJson('/api/competitors', {
      method: 'POST',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({ name: 'Vercel', website: 'javascript:alert(1)' })
    });
    assert.equal(badWebsite.status, 400);

    // Create real competitor
    const created = await reqJson('/api/competitors', {
      method: 'POST',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({
        name: 'Anthropic',
        website: 'https://anthropic.com',
        industry: 'Frontier AI Research & APIs',
        tagline: 'AI safety and foundation model provider',
        strategicFocus: ['Claude Enterprise', 'Tool Use'],
        techStack: ['Python', 'TypeScript'],
        headquarters: 'San Francisco, CA',
        threatLevel: 'HIGH',
        threatScore: 84
      })
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.slug, 'anthropic');
    assert.equal(created.body.data.isDemo, false);

    // Duplicate creation returns 409 Conflict
    const dup = await reqJson('/api/competitors', {
      method: 'POST',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({ name: 'Anthropic', website: 'https://anthropic.com' })
    });
    assert.equal(dup.status, 409);

    // Retrieve profile
    const profile = await reqJson('/api/competitors/anthropic');
    assert.equal(profile.status, 200);
    assert.equal(profile.body.data.name, 'Anthropic');
    assert.equal(profile.body.data.website, 'https://anthropic.com');

    // Update competitor
    const updated = await reqJson('/api/competitors/anthropic', {
      method: 'PUT',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({
        threatScore: 91,
        threatLevel: 'CRITICAL',
        headquarters: 'San Francisco, CA, USA'
      })
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.threatScore, 91);
    assert.equal(updated.body.data.threatLevel, 'CRITICAL');

    // Create associated event & verify cascade delete removes both
    const createdEvent = await reqJson('/api/events', {
      method: 'POST',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({
        competitorId: 'anthropic',
        category: 'Product',
        title: 'Claude Enterprise Plan Launch',
        summary: 'Launched enterprise security controls and workspace SSO.',
        date: '2026-09-01',
        sourceUrl: 'https://anthropic.com/news/claude-enterprise'
      })
    });
    assert.equal(createdEvent.status, 201);
    assert.equal(createdEvent.body.data.storageMode, 'postgresql');

    const deleted = await reqJson('/api/competitors/anthropic', {
      method: 'DELETE',
      headers: { 'x-api-key': adminKey }
    });
    assert.equal(deleted.status, 200);

    const afterDeleteEvents = await reqJson('/api/events');
    assert.equal(afterDeleteEvents.status, 200);
    assert.equal(afterDeleteEvents.body.count, 0);
  });

  it('persists ResearchRun, ResearchSource provenance, and CompetitiveEvent across research pipeline runs', async () => {
    const createRes = await reqJson('/api/competitors', {
      method: 'POST',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({
        name: 'Linear',
        website: 'https://linear.app',
        industry: 'Product Management SaaS'
      })
    });
    assert.equal(createRes.status, 201);
    const compId = createRes.body.data.id;

    // Run 1: 1 allowed fetched page, 1 robots-disallowed source with snippet
    const run1 = await liveResearchService.researchCompetitor({
      competitorId: compId,
      provider: {
        name: 'mock-provider',
        async search() {
          return {
            status: 'ok',
            results: [
              {
                title: 'Linear Insights Launch',
                url: 'https://linear.app/blog/insights',
                snippet: 'Linear announced Insights analytics.',
                publishedDate: '2026-08-12'
              },
              {
                title: 'Linear Private Notes',
                url: 'https://example.org/disallowed-report',
                snippet: 'Linear launched enterprise SSO integration for large teams.',
                publishedDate: '2026-08-15'
              }
            ]
          };
        }
      },
      fetchFn: async (url) => {
        if (url === 'https://linear.app/robots.txt') {
          return { finalUrl: url, statusCode: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /' };
        }
        if (url === 'https://example.org/robots.txt') {
          return { finalUrl: url, statusCode: 200, contentType: 'text/plain', body: 'User-agent: *\nDisallow: /disallowed-report' };
        }
        return {
          finalUrl: url,
          statusCode: 200,
          contentType: 'text/html',
          body: '<html><head><title>Linear Insights Launch</title></head><body><p>Linear launched Insights analytics on August 12, 2026 for engineering metrics.</p></body></html>'
        };
      },
      llmFn: async () => ({
        content: JSON.stringify([
          {
            competitorId: compId,
            title: 'Linear Launched Insights Analytics',
            category: 'Product',
            description: 'Linear launched Insights analytics for engineering metrics.',
            eventDate: '2026-08-12',
            sourceUrl: 'https://linear.app/blog/insights',
            evidenceExcerpt: 'Linear launched Insights analytics on August 12, 2026'
          },
          {
            competitorId: compId,
            title: 'Linear Launched Enterprise SSO',
            category: 'Feature',
            description: 'Linear launched enterprise SSO integration for large teams.',
            publicationDate: '2026-08-15',
            sourceUrl: 'https://example.org/disallowed-report',
            evidenceExcerpt: 'Linear launched enterprise SSO integration for large teams.'
          }
        ])
      })
    });

    assert.ok(run1.researchRunId);
    assert.equal(run1.sourcesDiscovered, 2);
    assert.equal(run1.sourcesBlockedByRobots, 1);
    assert.equal(run1.pagesFetched, 1);
    assert.equal(run1.newEventsIndexed, 2);

    // Verify ResearchRun history endpoint
    const runsApi = await reqJson(`/api/competitors/${compId}/research-runs`);
    assert.equal(runsApi.status, 200);
    assert.equal(runsApi.body.count, 1);
    assert.equal(runsApi.body.data[0].id, run1.researchRunId);
    assert.equal(runsApi.body.data[0].sourcesDiscovered, 2);
    assert.equal(runsApi.body.data[0].sourcesBlockedByRobots, 1);
    assert.equal(runsApi.body.data[0].pagesFetched, 1);
    assert.equal(runsApi.body.data[0].newEventsIndexed, 2);

    // Verify both ResearchSource records and provenance
    const persistedProfile = await reqJson(`/api/competitors/${compId}`);
    assert.equal(persistedProfile.status, 200);
    assert.equal(persistedProfile.body.data.events.length, 2);
    assert.equal(persistedProfile.body.data.sources.length, 2);

    const robotsSource = persistedProfile.body.data.sources.find((s) => s.url.includes('disallowed-report'));
    assert.equal(robotsSource.robotsPolicyStatus, 'robots_disallowed');
    assert.equal(robotsSource.evidenceQuality, 'snippet_only');

    // Run 2 deduplication: snippet_only event must NOT overwrite full_page event
    const run2 = await liveResearchService.researchCompetitor({
      competitorId: compId,
      provider: {
        name: 'mock-provider',
        async search() {
          return {
            status: 'ok',
            results: [
              {
                title: 'Linear Insights Launch',
                url: 'https://linear.app/blog/insights',
                snippet: 'Linear announced Insights.',
                publishedDate: '2026-08-12'
              }
            ]
          };
        }
      },
      fetchFn: async (url) => {
        if (url.endsWith('/robots.txt')) {
          return { finalUrl: url, statusCode: 404, contentType: 'text/plain', body: '' };
        }
        throw new Error('Transient fetch failure');
      },
      llmFn: async () => ({
        content: JSON.stringify([
          {
            competitorId: compId,
            title: 'Linear Launched Insights Analytics',
            category: 'Product',
            description: 'Linear announced Insights.',
            eventDate: '2026-08-12',
            sourceUrl: 'https://linear.app/blog/insights',
            evidenceExcerpt: 'Linear announced Insights.'
          }
        ])
      })
    });

    assert.equal(run2.newEventsIndexed, 0);
    assert.equal(run2.skippedDuplicatesCount, 1);
    const eventsAfterRun2 = await eventRepository.getByCompetitor(compId);
    const insightsEvent = eventsAfterRun2.find((e) => e.title.includes('Insights'));
    assert.equal(insightsEvent.evidenceQuality, 'full_page');

    // Also verify researchRuns persisted 2 runs total
    const allRuns = await researchRepository.listRunsByCompetitor(compId);
    assert.equal(allRuns.length, 2);
  });

  it('keeps PostgreSQL event persistence working even if Hindsight Cloud sync throws an error', async () => {
    await reqJson('/api/competitors', {
      method: 'POST',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({ name: 'Supabase', website: 'https://supabase.com' })
    });

    process.env.HINDSIGHT_API_KEY = 'fake-hindsight-key-for-sync-failure-test';
    const originalSync = hindsightMemoryService.syncEventToHindsight;
    hindsightMemoryService.syncEventToHindsight = async () => {
      throw new Error('Hindsight outage simulation');
    };

    try {
      const res = await reqJson('/api/events', {
        method: 'POST',
        headers: { 'x-api-key': adminKey },
        body: JSON.stringify({
          competitorId: 'supabase',
          category: 'Feature',
          title: 'Supabase Branching GA',
          summary: 'Announced Postgres branching generally available.',
          date: '2026-09-10',
          sourceUrl: 'https://supabase.com/blog/branching-ga'
        })
      });

      assert.equal(res.status, 201);
      assert.equal(res.body.data.storageMode, 'postgresql');
      assert.equal(res.body.data.hindsightSyncedAt, null);
      assert.equal(res.body.data.hindsightSyncStatus, 'failed');
      assert.match(res.body.data.hindsightSyncError, /Hindsight outage simulation/);
      assert.equal(res.body.data.hindsightSyncAttempts, 1);

      // Verify failure is observable in /api/health sync summary
      const healthBefore = await reqJson('/api/health');
      assert.equal(healthBefore.status, 200);
      assert.equal(healthBefore.body.hindsightSync.failed, 1);

      const stored = await reqJson('/api/events?competitorId=supabase');
      assert.equal(stored.status, 200);
      assert.equal(stored.body.count, 1);
      assert.equal(stored.body.data[0].title, 'Supabase Branching GA');
      assert.equal(stored.body.data[0].hindsightSyncStatus, 'failed');

      // Recover Hindsight & verify reconciliation retries failed event cleanly
      hindsightMemoryService.syncEventToHindsight = async (evt) => ({
        id: `hs-mem-${evt.id}`,
        synced: true
      });
      const reconcileRes = await reqJson('/api/events/reconcile-hindsight', {
        method: 'POST',
        headers: { 'x-api-key': adminKey },
        body: JSON.stringify({ competitorId: 'supabase' })
      });
      assert.equal(reconcileRes.status, 200);
      assert.equal(reconcileRes.body.data.attempted, 1);
      assert.equal(reconcileRes.body.data.synced, 1);
      assert.equal(reconcileRes.body.data.failed, 0);

      const storedAfter = await reqJson('/api/events?competitorId=supabase');
      assert.equal(storedAfter.body.data[0].hindsightSyncStatus, 'synced');
      assert.equal(storedAfter.body.data[0].hindsightSyncError, null);
      assert.equal(storedAfter.body.data[0].hindsightSyncAttempts, 2);
      assert.ok(storedAfter.body.data[0].hindsightMemoryId);
    } finally {
      hindsightMemoryService.syncEventToHindsight = originalSync;
      delete process.env.HINDSIGHT_API_KEY;
    }
  });

  it('allows legitimate distinct events with identical titles from different dates or source URLs', async () => {
    const createRes = await reqJson('/api/competitors', {
      method: 'POST',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({ name: 'Stripe', website: 'https://stripe.com' })
    });
    const compId = createRes.body.data.id;

    // Two distinct dated research runs using identical title "Pricing Update" from different URLs
    const run1 = await liveResearchService.researchCompetitor({
      competitorId: compId,
      provider: {
        name: 'mock-provider',
        async search() {
          return {
            status: 'ok',
            results: [{
              title: 'Stripe Q1 Pricing Update',
              url: 'https://stripe.com/blog/q1-pricing-update',
              snippet: 'Stripe introduced Q1 European card processing fee updates.',
              publishedDate: '2026-01-15'
            }]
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
          body: '<html><head><title>Pricing Update</title></head><body><p>On January 15, 2026, Stripe introduced Q1 European card processing fee updates.</p></body></html>'
        };
      },
      llmFn: async () => ({
        content: JSON.stringify([{
          competitorId: compId,
          title: 'Pricing Update',
          category: 'Pricing',
          description: 'Stripe introduced Q1 European card processing fee updates.',
          eventDate: '2026-01-15',
          sourceUrl: 'https://stripe.com/blog/q1-pricing-update',
          evidenceExcerpt: 'On January 15, 2026, Stripe introduced Q1 European card processing fee updates.'
        }])
      })
    });

    assert.equal(run1.newEventsIndexed, 1);

    const run2 = await liveResearchService.researchCompetitor({
      competitorId: compId,
      provider: {
        name: 'mock-provider',
        async search() {
          return {
            status: 'ok',
            results: [{
              title: 'Stripe Q3 Pricing Update',
              url: 'https://stripe.com/blog/q3-pricing-update',
              snippet: 'Stripe rolled out new billing metering enterprise tiers.',
              publishedDate: '2026-06-20'
            }]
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
          body: '<html><head><title>Pricing Update</title></head><body><p>On June 20, 2026, Stripe rolled out new billing metering enterprise tiers.</p></body></html>'
        };
      },
      llmFn: async () => ({
        content: JSON.stringify([{
          competitorId: compId,
          title: 'Pricing Update',
          category: 'Pricing',
          description: 'Stripe rolled out new billing metering enterprise tiers.',
          eventDate: '2026-06-20',
          sourceUrl: 'https://stripe.com/blog/q3-pricing-update',
          evidenceExcerpt: 'On June 20, 2026, Stripe rolled out new billing metering enterprise tiers.'
        }])
      })
    });

    assert.equal(run2.newEventsIndexed, 1);
    const events = await eventRepository.getByCompetitor(compId);
    assert.equal(events.length, 2, 'Both distinct Pricing Update events must be persisted without P2002 collision');
  });
});
