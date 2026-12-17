import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from '../src/server.js';
import {
  getAllowedOrigins,
  validateProductionStartupConfig
} from '../src/middleware/security.js';
import { redactMetadata, redactSensitiveString } from '../src/utils/logger.js';
import { createTavilyProvider, createBraveProvider } from '../src/services/researchProviderService.js';
import { strategicRepository } from '../src/repositories/strategicRepository.js';
import { liveResearchService } from '../src/services/liveResearchService.js';
import { setPrismaClientForTest } from '../src/db/prismaClient.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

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

describe('Phase 7 Production Readiness & Hardening Tests', () => {
  const savedEnv = { ...process.env };

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = 'phase7-strong-production-secret-key-012345';
    delete process.env.DATABASE_URL;
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.ENABLE_DEBUG_ENDPOINTS;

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
    process.env.ADMIN_API_KEY = 'phase7-strong-production-secret-key-012345';
    delete process.env.DATABASE_URL;
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.ENABLE_DEBUG_ENDPOINTS;
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  it('validates mandatory production startup configuration fail-closed', () => {
    const devResult = validateProductionStartupConfig({ NODE_ENV: 'development' });
    assert.equal(devResult.valid, true);

    const missingAll = validateProductionStartupConfig({ NODE_ENV: 'production' });
    assert.equal(missingAll.valid, false);
    assert.ok(missingAll.errors.some((e) => e.includes('ADMIN_API_KEY')));
    assert.ok(missingAll.errors.some((e) => e.includes('DATABASE_URL')));

    const weakAndUnsafe = validateProductionStartupConfig({
      NODE_ENV: 'production',
      ADMIN_API_KEY: 'too-short',
      DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/compintel',
      ENABLE_DEBUG_ENDPOINTS: 'true',
      ALLOWED_ORIGINS: 'https://app.example.com,*'
    });
    assert.equal(weakAndUnsafe.valid, false);
    assert.ok(weakAndUnsafe.errors.some((e) => e.includes('at least 24')));
    assert.ok(weakAndUnsafe.errors.some((e) => e.includes('ENABLE_DEBUG_ENDPOINTS')));
    assert.ok(weakAndUnsafe.errors.some((e) => e.includes('wildcard "*"')));

    const validProd = validateProductionStartupConfig({
      NODE_ENV: 'production',
      ADMIN_API_KEY: '0123456789abcdef0123456789abcdef',
      DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/compintel?sslmode=require',
      ALLOWED_ORIGINS: 'https://app.compintel.example.com',
      ENABLE_DEBUG_ENDPOINTS: 'false'
    });
    assert.equal(validProd.valid, true);
    assert.equal(validProd.errors.length, 0);
  });

  it('permits PUT/PATCH/DELETE in CORS for allowed origins and strips wildcard "*"', async () => {
    process.env.ALLOWED_ORIGINS = 'https://app.example.com, *';
    assert.deepEqual(getAllowedOrigins(), ['https://app.example.com']);

    const preflight = await fetch(`${baseUrl}/api/intelligence/alerts/alert-1`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example.com',
        'Access-Control-Request-Method': 'PATCH'
      }
    });
    assert.equal(preflight.status, 204);
    const allowMethods = preflight.headers.get('access-control-allow-methods') || '';
    assert.ok(allowMethods.includes('PUT'));
    assert.ok(allowMethods.includes('PATCH'));
    assert.ok(allowMethods.includes('DELETE'));

    const blockedPreflight = await reqJson('/api/competitors/novastack', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example.org',
        'Access-Control-Request-Method': 'DELETE'
      }
    });
    assert.equal(blockedPreflight.status, 403);
  });

  it('serves /api/ready, /api/health telemetry, security headers, X-Request-Id, and JSON 404', async () => {
    const readyRes = await reqJson('/api/ready');
    assert.equal(readyRes.status, 200);
    assert.equal(readyRes.body.status, 'ready');
    assert.ok(readyRes.headers.get('x-request-id'));
    assert.equal(readyRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(readyRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(readyRes.headers.get('cross-origin-opener-policy'), 'same-origin');

    // Unconfigured DB returns 503 not_ready on /api/ready
    uninstallMockPrisma();
    const unreadyRes = await reqJson('/api/ready');
    assert.equal(unreadyRes.status, 503);
    assert.equal(unreadyRes.body.status, 'not_ready');
    mockDb = installMockPrisma({ seedDefaults: true });

    // Production without ADMIN_API_KEY returns 503 on /api/ready
    process.env.NODE_ENV = 'production';
    delete process.env.ADMIN_API_KEY;
    const prodNoAuthReady = await reqJson('/api/ready');
    assert.equal(prodNoAuthReady.status, 503);

    process.env.NODE_ENV = 'test';
    process.env.ADMIN_API_KEY = 'phase7-strong-production-secret-key-012345';

    const healthRes = await reqJson('/api/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.body.status, 'online');
    assert.equal(healthRes.body.readiness, 'ready');
    assert.ok(healthRes.body.researchProvider);
    assert.equal(typeof healthRes.body.uptimeSeconds, 'number');

    const notFoundRes = await reqJson('/api/unknown-endpoint-check');
    assert.equal(notFoundRes.status, 404);
    assert.equal(notFoundRes.body.success, false);
    assert.ok(notFoundRes.body.requestId);
  });

  it('redacts database passwords, Bearer tokens, and vendor keys in logs', () => {
    const rawMsg = 'Failed connecting postgresql://admin:SuperSecretPass!@db.internal:5432/prod using Bearer eyJhbGciOi.token and gsk_liveSecretKey12345';
    const redacted = redactSensitiveString(rawMsg);
    assert.equal(redacted.includes('SuperSecretPass!'), false);
    assert.equal(redacted.includes('eyJhbGciOi'), false);
    assert.equal(redacted.includes('gsk_liveSecretKey12345'), false);
    assert.ok(redacted.includes('[REDACTED]'));

    const meta = redactMetadata({
      apiKey: 'secret-val',
      authorization: 'Bearer top-secret',
      databaseUrl: 'postgresql://postgres:pw123@localhost:5432/db',
      safeField: 'novastack'
    });
    assert.equal(meta.apiKey, '[REDACTED]');
    assert.equal(meta.authorization, '[REDACTED]');
    assert.equal(meta.databaseUrl, '[REDACTED]');
    assert.equal(meta.safeField, 'novastack');
  });

  it('retries external search providers once on transient 5xx without retrying 429', async () => {
    process.env.TAVILY_API_KEY = 'tvly-test-key-123';
    let tavilyCalls = 0;
    const tavily = createTavilyProvider({
      fetchFn: async () => {
        tavilyCalls += 1;
        if (tavilyCalls === 1) {
          return { statusCode: 502, contentType: 'application/json', body: '{}' };
        }
        return {
          statusCode: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            results: [{ title: 'Launch', url: 'https://novastack.io/launch', content: 'Enterprise v2 launch' }]
          })
        };
      }
    });

    const tavilyRes = await tavily.search({ query: 'NovaStack' });
    assert.equal(tavilyCalls, 2);
    assert.equal(tavilyRes.status, 'ok');
    assert.equal(tavilyRes.results.length, 1);

    process.env.BRAVE_SEARCH_API_KEY = 'brave-test-key-123';
    let braveCalls = 0;
    const brave = createBraveProvider({
      fetchFn: async () => {
        braveCalls += 1;
        return { statusCode: 429, contentType: 'application/json', body: '{}' };
      }
    });
    const braveRes = await brave.search({ query: 'NovaStack' });
    assert.equal(braveCalls, 1);
    assert.equal(braveRes.status, 'rate_limited');
  });

  it('handles concurrent duplicate alert creation (P2002 race) idempotently', async () => {
    const existingAlert = { id: 'alert-winner', competitorId: 'novastack', dedupeKey: 'event:evt-1', title: 'Alert' };
    let findCalls = 0;
    setPrismaClientForTest({
      intelligenceAlert: {
        findUnique: async () => {
          findCalls += 1;
          return findCalls === 1 ? null : existingAlert;
        },
        create: async () => {
          const err = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
      }
    });

    const res = await strategicRepository.upsertAlertIfNew({
      competitorId: 'novastack',
      dedupeKey: 'event:evt-1',
      title: 'Alert',
      description: 'Desc'
    });
    assert.equal(res.created, false);
    assert.equal(res.alert.id, 'alert-winner');
  });

  it('prevents concurrent duplicate liveResearchService scans for the same competitor', async () => {
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });

    const firstRunPromise = liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      signalFetcher: async () => {
        await firstGate;
        return [];
      }
    });

    // Wait one microtask tick so first run enters activeResearchCompetitors
    await new Promise((r) => setTimeout(r, 15));

    const concurrentRes = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      signalFetcher: async () => []
    });
    assert.equal(concurrentRes.status, 'already_running');

    releaseFirst();
    const firstRes = await firstRunPromise;
    assert.equal(firstRes.status, 'empty');

    // Lock released after completion: subsequent run executes cleanly
    const thirdRes = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      signalFetcher: async () => []
    });
    assert.equal(thirdRes.status, 'empty');
  });

  it('ensures built client production assets contain no localhost API URLs or server secrets', async () => {
    const distAssetsDir = path.join(REPO_ROOT, 'client', 'dist', 'assets');
    const files = await fs.readdir(distAssetsDir);
    const jsFiles = files.filter((f) => f.endsWith('.js'));
    assert.ok(jsFiles.length > 0);

    for (const file of jsFiles) {
      const content = await fs.readFile(path.join(distAssetsDir, file), 'utf8');
      assert.equal(content.includes('localhost:5000'), false, `${file} must not hardcode localhost:5000`);
      assert.equal(content.includes('127.0.0.1:5000'), false, `${file} must not hardcode 127.0.0.1:5000`);
      assert.equal(content.includes('DATABASE_URL'), false, `${file} must not mention DATABASE_URL`);
      assert.equal(content.includes('postgresql://'), false, `${file} must not contain postgresql:// URI`);
      assert.equal(content.includes('VITE_ADMIN_API_KEY'), false, `${file} must not embed VITE_ADMIN_API_KEY`);
      assert.equal(content.includes('VITE_GROQ_API_KEY'), false, `${file} must not embed VITE_GROQ_API_KEY`);
      assert.equal(content.includes('VITE_TAVILY_API_KEY'), false, `${file} must not embed VITE_TAVILY_API_KEY`);
      assert.equal(content.includes('VITE_HINDSIGHT_API_KEY'), false, `${file} must not embed VITE_HINDSIGHT_API_KEY`);
    }
  });
});
