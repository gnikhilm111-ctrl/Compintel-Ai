import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { app } from '../src/server.js';
import { clearAllSessions } from '../src/middleware/security.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIST_DIR = path.resolve(__dirname, '..', '..', 'client', 'dist');
const CLIENT_INDEX_HTML = path.join(CLIENT_DIST_DIR, 'index.html');

let server;
let baseUrl;
let origTrustProxy;

function rawHttpRequest(port, { path: reqPath, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('Production Static Asset Serving & Same-Origin CORS Regression Tests', () => {
  const savedEnv = { ...process.env };
  const adminKey = 'prod-static-asset-test-admin-key-012345';

  before(async () => {
    origTrustProxy = app.get('trust proxy');
    app.set('trust proxy', 1);

    process.env.NODE_ENV = 'production';
    process.env.DISABLE_RATE_LIMIT = 'false';
    process.env.ADMIN_API_KEY = adminKey;
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.SERVE_CLIENT;

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    installMockPrisma({ seedDefaults: true });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    app.set('trust proxy', origTrustProxy);
    uninstallMockPrisma();
    clearAllSessions();
    process.env = savedEnv;
  });

  beforeEach(() => {
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_API_KEY = adminKey;
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.SERVE_CLIENT;
    clearAllSessions();
    installMockPrisma({ seedDefaults: true });
  });

  it('serves index.html, built CSS (text/css), and built JS even when browser sends crossorigin Origin header in production', async () => {
    assert.equal(fs.existsSync(CLIENT_INDEX_HTML), true, 'client/dist/index.html must exist before running static asset tests');
    const html = fs.readFileSync(CLIENT_INDEX_HTML, 'utf8');

    const cssMatch = html.match(/href="(\/assets\/[^"]+\.css)"/);
    const jsMatch = html.match(/src="(\/assets\/[^"]+\.js)"/);
    assert.ok(cssMatch, 'Expected CSS asset tag in built client/dist/index.html');
    assert.ok(jsMatch, 'Expected JS asset tag in built client/dist/index.html');

    const cssPath = cssMatch[1];
    const jsPath = jsMatch[1];

    // 1. GET / serves React SPA HTML with 200 and security headers
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get('content-type') || '', /text\/html/i);
    assert.equal(rootRes.headers.get('x-content-type-options'), 'nosniff');
    const rootBody = await rootRes.text();
    assert.ok(rootBody.includes(cssPath));
    assert.ok(rootBody.includes(jsPath));

    const port = server.address().port;
    const renderHostHeaders = {
      Host: 'compintel-ai-ymv4.onrender.com',
      'X-Forwarded-Proto': 'https'
    };

    // 2a. CSS with NO Origin header -> 200 text/css
    const cssNoOrigin = await rawHttpRequest(port, {
      path: cssPath,
      headers: { ...renderHostHeaders }
    });
    assert.equal(cssNoOrigin.status, 200, `Expected 200 for ${cssPath} without Origin`);
    assert.match(cssNoOrigin.headers['content-type'] || '', /^text\/css\b/i);
    assert.ok(cssNoOrigin.text.length > 0);

    // 2b. CSS with exact Render same-origin HTTPS Origin (simulating <link rel="stylesheet" crossorigin>) -> 200 text/css
    const cssSameOrigin = await rawHttpRequest(port, {
      path: cssPath,
      headers: {
        ...renderHostHeaders,
        Origin: 'https://compintel-ai-ymv4.onrender.com'
      }
    });
    assert.equal(cssSameOrigin.status, 200, `Expected 200 for ${cssPath} with same-origin Origin`);
    assert.match(cssSameOrigin.headers['content-type'] || '', /^text\/css\b/i);
    assert.equal(cssSameOrigin.headers['x-content-type-options'], 'nosniff');
    assert.ok(cssSameOrigin.text.length > 0);

    // 2c. CSS with unrelated Origin remains publicly accessible (static content independent of API CORS)
    const cssUnrelatedOrigin = await rawHttpRequest(port, {
      path: cssPath,
      headers: {
        ...renderHostHeaders,
        Origin: 'https://unrelated-browser-origin.example.org'
      }
    });
    assert.equal(cssUnrelatedOrigin.status, 200, `Expected 200 for ${cssPath} with unrelated Origin`);
    assert.match(cssUnrelatedOrigin.headers['content-type'] || '', /^text\/css\b/i);

    // 3. JS with exact Render same-origin HTTPS Origin (simulating <script type="module" crossorigin>) -> 200 JavaScript MIME type
    const jsRes = await rawHttpRequest(port, {
      path: jsPath,
      headers: {
        ...renderHostHeaders,
        Origin: 'https://compintel-ai-ymv4.onrender.com'
      }
    });
    assert.equal(jsRes.status, 200, `Expected 200 for ${jsPath} with same-origin Origin`);
    assert.match(jsRes.headers['content-type'] || '', /javascript/i);
    assert.equal(jsRes.headers['x-content-type-options'], 'nosniff');
    assert.ok(jsRes.text.length > 0);

    // 4. SPA client routes continue serving index.html
    const spaRes = await fetch(`${baseUrl}/timeline`);
    assert.equal(spaRes.status, 200);
    assert.match(spaRes.headers.get('content-type') || '', /text\/html/i);
  });

  it('returns genuine 404 for missing static assets under /assets/* instead of 200 index.html or 403', async () => {
    const missingCss = await fetch(`${baseUrl}/assets/missing-style-999.css`, {
      headers: { Origin: 'https://compintel-ai-ymv4.onrender.com' }
    });
    assert.equal(missingCss.status, 404);

    const missingJs = await fetch(`${baseUrl}/assets/missing-script-999.js`);
    assert.equal(missingJs.status, 404);
  });

  it('allows same-origin API auth/write calls in unified production without ALLOWED_ORIGINS while blocking evil cross-origin and unauthenticated requests', async () => {
    const localOrigin = baseUrl;

    // 1. Disallowed external Origin on /api/* is still blocked with 403
    const evilHealth = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil-attacker.example.com' }
    });
    assert.equal(evilHealth.status, 403);

    // 2. Unauthenticated write endpoint still returns 401
    const unauthPost = await fetch(`${baseUrl}/api/competitors`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: localOrigin
      },
      body: JSON.stringify({ name: 'Unauthorized Co' })
    });
    assert.equal(unauthPost.status, 401);

    // 3. Same-origin login session works with ALLOWED_ORIGINS unset (browser sends Origin automatically on POST)
    const loginRes = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: localOrigin
      },
      body: JSON.stringify({ apiKey: adminKey })
    });
    assert.equal(loginRes.status, 200);
    const loginData = await loginRes.json();
    assert.equal(loginData.authenticated, true);
    assert.ok(loginData.csrfToken);
    const cookiePair = (loginRes.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookiePair.startsWith('compintel_sid='));

    // 4. CSRF protection remains enforced on cookie-authenticated write requests
    const badCsrfPost = await fetch(`${baseUrl}/api/competitors`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: localOrigin,
        Cookie: cookiePair,
        'x-csrf-token': 'invalid-csrf-token'
      },
      body: JSON.stringify({ name: 'CSRF Check Co' })
    });
    assert.equal(badCsrfPost.status, 403);

    // 5. Valid same-origin session + CSRF token succeeds
    const validPost = await fetch(`${baseUrl}/api/competitors`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: localOrigin,
        Cookie: cookiePair,
        'x-csrf-token': loginData.csrfToken
      },
      body: JSON.stringify({ name: 'Render Unified Co', website: 'https://render-unified.example' })
    });
    assert.equal(validPost.status, 201);

    // 6. Debug endpoint remains disabled (403) in production
    const debugRes = await fetch(`${baseUrl}/api/hindsight/debug-memory`, {
      headers: { 'x-api-key': adminKey }
    });
    assert.equal(debugRes.status, 403);
  });

  it('recognizes X-Forwarded-Proto + Host behind TLS proxy for same-origin API requests on Render while rejecting disallowed origins', async () => {
    const port = server.address().port;
    const sameOriginRes = await rawHttpRequest(port, {
      path: '/api/health',
      headers: {
        Host: 'compintel-ai-ymv4.onrender.com',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://compintel-ai-ymv4.onrender.com'
      }
    });
    assert.equal(sameOriginRes.status, 200);
    assert.equal(sameOriginRes.headers['access-control-allow-origin'], 'https://compintel-ai-ymv4.onrender.com');

    const crossOriginRes = await rawHttpRequest(port, {
      path: '/api/health',
      headers: {
        Host: 'compintel-ai-ymv4.onrender.com',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://evil-attacker.example.com'
      }
    });
    assert.equal(crossOriginRes.status, 403);
  });
});
