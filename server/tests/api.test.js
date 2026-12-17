import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../src/server.js';
import { clearLocalMemoryStore } from '../src/services/hindsightMemoryService.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

let server;
let baseUrl;
let mockDb;

async function request(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, body: json };
}

describe('CompIntel AI API Integration & Security Tests', () => {
  const savedEnv = { ...process.env };

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_MODEL;
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;
    process.env.ADMIN_API_KEY = 'test-secret-admin-key';
    delete process.env.ENABLE_DEBUG_ENDPOINTS;

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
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
    clearLocalMemoryStore();
    mockDb.reset({ reseed: true });
  });

  it('reports honest unconfigured status on /api/health when API keys are missing', async () => {
    const res = await request('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'online');
    assert.equal(res.body.groqConfigured, false);
    assert.equal(res.body.hindsightCloud.status, 'unconfigured');
  });

  it('returns tracked competitors and honest zeroed stats when no events are indexed', async () => {
    const compRes = await request('/api/competitors');
    assert.equal(compRes.status, 200);
    assert.equal(compRes.body.count, 3);
    assert.deepEqual(
      compRes.body.data.map((c) => c.id),
      ['novastack', 'cloudforge', 'datapilot']
    );
    assert.equal(compRes.body.data[0].recentShift, null);

    const statsRes = await request('/api/stats');
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.body.data.totalCompetitors, 3);
    assert.equal(statsRes.body.data.totalMemoryEvents, 0);
    assert.equal(statsRes.body.data.criticalThreatsCount, 0);
    assert.equal(statsRes.body.data.aiConfidenceScore, null);
  });

  it('returns 404 for unknown competitor IDs on profile and events routes', async () => {
    const profileRes = await request('/api/competitors/nexus-ai');
    assert.equal(profileRes.status, 404);

    const eventsRes = await request('/api/competitors/nexus-ai/events');
    assert.equal(eventsRes.status, 404);
  });

  it('enforces write authorization on POST /api/events and POST /api/competitors/:id/research', async () => {
    const unauthEvent = await request('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        competitorId: 'novastack',
        title: 'Unauthorized Event',
        summary: 'Should be rejected without ADMIN_API_KEY.'
      })
    });
    assert.equal(unauthEvent.status, 401);

    const badTokenEvent = await request('/api/events', {
      method: 'POST',
      headers: { 'x-api-key': 'wrong-key' },
      body: JSON.stringify({
        competitorId: 'novastack',
        title: 'Forbidden Event',
        summary: 'Should be rejected with wrong ADMIN_API_KEY.'
      })
    });
    assert.equal(badTokenEvent.status, 403);

    const unauthResearch = await request('/api/competitors/novastack/research', {
      method: 'POST',
      body: JSON.stringify({})
    });
    assert.equal(unauthResearch.status, 401);
  });

  it('rejects javascript: and data: source URLs on POST /api/events', async () => {
    const jsUrlRes = await request('/api/events', {
      method: 'POST',
      headers: { 'x-api-key': 'test-secret-admin-key' },
      body: JSON.stringify({
        competitorId: 'novastack',
        title: 'XSS Attempt',
        summary: 'Attempting unsafe javascript URL scheme.',
        sourceUrl: 'javascript:alert(1)'
      })
    });
    assert.equal(jsUrlRes.status, 400);
    assert.ok(jsUrlRes.body.error.includes('http:// or https://'));

    const dataUrlRes = await request('/api/events', {
      method: 'POST',
      headers: { 'x-api-key': 'test-secret-admin-key' },
      body: JSON.stringify({
        competitorId: 'cloudforge',
        title: 'Data URI Attempt',
        summary: 'Attempting unsafe data URL scheme.',
        sourceUrl: 'data:text/html,<script>alert(1)</script>'
      })
    });
    assert.equal(dataUrlRes.status, 400);
  });

  it('creates valid events and filters timeline accurately by query, competitorId, and category', async () => {
    const createA = await request('/api/events', {
      method: 'POST',
      headers: { 'x-api-key': 'test-secret-admin-key' },
      body: JSON.stringify({
        competitorId: 'novastack',
        title: 'Launched Private VPC',
        summary: 'NovaStack launched single-tenant private VPC hosting.',
        category: 'Product',
        severity: 'HIGH',
        impactScore: 85,
        date: '2026-07-04',
        sourceUrl: 'https://novastack.io/vpc'
      })
    });
    assert.equal(createA.status, 201);
    assert.equal(createA.body.data.competitorName, 'NovaStack');

    const createB = await request('/api/events', {
      method: 'POST',
      headers: { 'x-api-key': 'test-secret-admin-key' },
      body: JSON.stringify({
        competitorId: 'cloudforge',
        title: 'Reduced Cloud Pricing by 30%',
        summary: 'CloudForge lowered managed hosting prices.',
        category: 'Pricing',
        severity: 'CRITICAL',
        impactScore: 91,
        date: '2026-03-15',
        sourceUrl: 'https://cloudforge.dev/pricing'
      })
    });
    assert.equal(createB.status, 201);

    const queryVpc = await request('/api/events?query=VPC');
    assert.equal(queryVpc.status, 200);
    assert.equal(queryVpc.body.count, 1);
    assert.equal(queryVpc.body.data[0].title, 'Launched Private VPC');

    const filterPricing = await request('/api/events?competitorId=cloudforge&category=Pricing');
    assert.equal(filterPricing.status, 200);
    assert.equal(filterPricing.body.count, 1);
    assert.equal(filterPricing.body.data[0].competitorId, 'cloudforge');

    const badLimit = await request('/api/events?limit=abc');
    assert.equal(badLimit.status, 400);
  });

  it('protects debug endpoint and rejects disallowed CORS origins', async () => {
    const debugRes = await request('/api/hindsight/debug-memory');
    assert.equal(debugRes.status, 403);

    const corsRes = await request('/api/health', {
      headers: { Origin: 'https://evil-attacker.example.com' }
    });
    assert.equal(corsRes.status, 403);
  });

  it('returns honest non-fabricated AI fallback when GROQ_API_KEY and events are absent (auth required)', async () => {
    const anonChat = await request('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ message: 'Summarize NovaStack pricing strategy' })
    });
    assert.equal(anonChat.status, 401);

    const chatRes = await request('/api/chat', {
      method: 'POST',
      headers: { 'x-api-key': 'test-secret-admin-key' },
      body: JSON.stringify({ message: 'Summarize NovaStack pricing strategy' })
    });
    assert.equal(chatRes.status, 200);
    assert.ok(chatRes.body.reply.includes('No intelligence data available yet'));
    assert.equal(chatRes.body.reply.includes('2026-04-05'), false);
  });
});
