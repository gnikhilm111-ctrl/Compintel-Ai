import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../src/server.js';
import { validateProductionStartupConfig } from '../src/middleware/security.js';
import { DatabaseUnavailableError, wrapDatabaseError } from '../src/db/prismaClient.js';
import { getHindsightClient, hindsightMemoryService } from '../src/services/hindsightMemoryService.js';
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

describe('Phase 8 Final Verification & Stabilization Tests', () => {
  const savedEnv = { ...process.env };

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = 'phase8-verification-secret-key-012345';
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.GROQ_API_KEY;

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
  });

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = 'phase8-verification-secret-key-012345';
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.HINDSIGHT_TIMEOUT_MS;
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  it('exempts /api/ready from generalRateLimiter and sets Content-Security-Policy header', async () => {
    process.env.DISABLE_RATE_LIMIT = 'false';

    // Exhaust generalRateLimiter (120/min)
    let hit429 = false;
    for (let i = 0; i < 125; i += 1) {
      const r = await reqJson('/api/stats');
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, 'Expected generalRateLimiter to throttle /api/stats');

    // /api/ready must remain responsive (200) for load balancers
    const readyRes = await reqJson('/api/ready');
    assert.equal(readyRes.status, 200);
    assert.equal(readyRes.body.status, 'ready');
    const csp = readyRes.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
  });

  it('resolves competitor slugs and returns 404 for unknown competitorId on alerts & reconcile routes', async () => {
    // Create competitor with distinct cuid-style ID and slug
    await mockDb.competitor.create({
      data: { id: 'comp-cuid-123', slug: 'acme-cloud', name: 'Acme Cloud' }
    });
    await mockDb.intelligenceAlert.create({
      data: {
        competitorId: 'comp-cuid-123',
        dedupeKey: 'event:e1',
        title: 'Acme Pricing Alert',
        description: 'Price change',
        category: 'Pricing',
        severity: 'HIGH',
        status: 'new'
      }
    });

    const slugAlerts = await reqJson('/api/intelligence/alerts?competitorId=acme-cloud');
    assert.equal(slugAlerts.status, 200);
    assert.equal(slugAlerts.body.count, 1);
    assert.equal(slugAlerts.body.data[0].title, 'Acme Pricing Alert');

    const missingAlerts = await reqJson('/api/intelligence/alerts?competitorId=does-not-exist');
    assert.equal(missingAlerts.status, 404);

    const missingReconcile = await reqJson('/api/events/reconcile-hindsight', {
      method: 'POST',
      headers: { 'x-api-key': 'phase8-verification-secret-key-012345' },
      body: JSON.stringify({ competitorId: 'does-not-exist' })
    });
    assert.equal(missingReconcile.status, 404);
  });

  it('enforces bounded HINDSIGHT_TIMEOUT_MS on recall() so stalled Hindsight never hangs', async () => {
    process.env.HINDSIGHT_API_KEY = 'hsk_phase8_timeout_test_key_123';
    process.env.HINDSIGHT_TIMEOUT_MS = '500';
    const client = getHindsightClient();
    const origRecall = client.recall;
    client.recall = () => new Promise(() => {});

    try {
      await assert.rejects(
        () => hindsightMemoryService.queryMemory({ competitorId: 'novastack', query: 'pricing' }),
        (err) => err.code === 'HINDSIGHT_TIMEOUT'
      );
    } finally {
      client.recall = origRecall;
    }
  });

  it('enforces cumulative timeout budget across redirect hops in safeFetchExternalUrl', async () => {
    let hopCount = 0;
    const fakeRequestImpl = (_opts, cb) => {
      hopCount += 1;
      const reqStub = {
        destroyed: false,
        on() { return this; },
        write() {},
        end() {
          setTimeout(() => {
            const resHeaders = hopCount < 3
              ? { location: `https://example.com/hop-${hopCount + 1}` }
              : { 'content-type': 'text/plain' };
            const resStub = {
              statusCode: hopCount < 3 ? 302 : 200,
              headers: resHeaders,
              resume() {},
              destroy() {},
              on(evt, fn) {
                if (evt === 'data' && hopCount === 3) fn(Buffer.from('done'));
                if (evt === 'end' && hopCount === 3) fn();
                return this;
              }
            };
            cb(resStub);
          }, 45);
        },
        destroy() { this.destroyed = true; }
      };
      return reqStub;
    };

    // 3 hops x 45ms = 135ms > totalTimeoutMs=80ms -> must fail with REQUEST_TIMEOUT rather than 3x resetting budget
    await assert.rejects(
      () => safeFetchExternalUrl('https://example.com/hop-1', {
        totalTimeoutMs: 80,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: fakeRequestImpl
      }),
      (err) => err.code === 'REQUEST_TIMEOUT'
    );
  });

  it('aligns SERVE_CLIENT and COOKIE_SAME_SITE production startup warnings accurately', () => {
    const unified = validateProductionStartupConfig(
      {
        NODE_ENV: 'production',
        ADMIN_API_KEY: '0123456789abcdef0123456789abcdef',
        DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/compintel'
      },
      { hasBuiltClient: true }
    );
    assert.equal(unified.valid, true);
    assert.equal(unified.warnings.length, 0);

    const splitLax = validateProductionStartupConfig(
      {
        NODE_ENV: 'production',
        ADMIN_API_KEY: '0123456789abcdef0123456789abcdef',
        DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/compintel',
        ALLOWED_ORIGINS: 'https://app.example.com',
        SERVE_CLIENT: 'false'
      },
      { hasBuiltClient: false }
    );
    assert.equal(splitLax.valid, true);
    assert.ok(splitLax.warnings.some((w) => w.includes('COOKIE_SAME_SITE=None')));
  });

  it('resolves competitor slug to canonical ID in runCompetitiveAnalysis (/api/chat)', async () => {
    const comp = await mockDb.competitor.create({
      data: { id: 'comp-cuid-slugtest', slug: 'slug-test-corp', name: 'Completely Different Title Co' }
    });
    await mockDb.competitiveEvent.create({
      data: {
        competitorId: comp.id,
        title: 'Enterprise Tier Launch',
        normalizedTitle: 'enterprise tier launch',
        description: 'Launched enterprise SSO plan.',
        category: 'Pricing',
        severity: 'HIGH',
        eventDate: new Date('2026-09-01T00:00:00.000Z')
      }
    });

    const res = await reqJson('/api/chat', {
      method: 'POST',
      headers: { 'x-api-key': 'phase8-verification-secret-key-012345' },
      body: JSON.stringify({
        message: 'Summarize enterprise moves',
        competitorId: 'slug-test-corp'
      })
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.memoriesUsed.length, 1);
    assert.equal(res.body.memoriesUsed[0].competitorId, 'comp-cuid-slugtest');
  });

  it('translates PrismaClientInitializationError and pool timeout P2024 into 503 DatabaseUnavailableError', () => {
    const initErr = new Error("Can't reach database server at `db.example.com:6543`");
    initErr.name = 'PrismaClientInitializationError';

    const wrapped = wrapDatabaseError(initErr, 'Failed to query');
    assert.ok(wrapped instanceof DatabaseUnavailableError);
    assert.equal(wrapped.statusCode, 503);
    assert.equal(wrapped.code, 'P1001');

    const poolErr = new Error('Timed out fetching a new connection from the connection pool');
    poolErr.code = 'P2024';
    const wrappedPool = wrapDatabaseError(poolErr, 'Failed to query');
    assert.ok(wrappedPool instanceof DatabaseUnavailableError);
    assert.equal(wrappedPool.statusCode, 503);
    assert.equal(wrappedPool.code, 'P2024');
  });
});
