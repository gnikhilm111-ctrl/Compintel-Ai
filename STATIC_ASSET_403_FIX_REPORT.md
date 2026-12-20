# CompIntel AI — Production Static Asset 403 Fix Report

## 1. Confirmed Root Cause

On `https://compintel-ai-ymv4.onrender.com`, the browser received `200 OK` HTML for `GET /` (`client/dist/index.html`) and then failed with `403` (`Content-Type: application/json`) on both:

- `GET /assets/index-so0xeXL4.css` (`Refused to apply stylesheet because its MIME type ('application/json') is not a supported stylesheet MIME type`)
- `GET /assets/index-BXxKAurh.js`

### Exact Request Trace
1. Vite outputs `crossorigin` attributes on both production asset tags in `client/dist/index.html`:
   - `<script type="module" crossorigin src="/assets/index-BXxKAurh.js"></script>`
   - `<link rel="stylesheet" crossorigin href="/assets/index-so0xeXL4.css">`
2. Because of the `crossorigin` attribute, browsers send an `Origin: https://compintel-ai-ymv4.onrender.com` header even on **same-origin** requests to `/assets/*` (and browsers also send `Origin` on same-origin `POST`/`PUT`/`PATCH`/`DELETE` `fetch()` calls to `/api/*`).
3. In [server.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/server.js), `app.use(cors(createCorsOptions()))` was previously mounted globally before `express.static(CLIENT_DIST_DIR)`.
4. In unified Render deployments where `ALLOWED_ORIGINS` is unset (`NODE_ENV=production`), `getAllowedOrigins()` in [security.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/middleware/security.js) returned `[]`, and `createCorsOptions()` did not treat verified same-origin `Origin === ${req.protocol}://${req.get('host')}` requests as allowed.
5. Consequently, `cors()` rejected `GET /assets/index-so0xeXL4.css` and `GET /assets/index-BXxKAurh.js` with `403 Error("CORS policy blocked origin 'https://compintel-ai-ymv4.onrender.com'.")`, and Express's JSON error handler returned `HTTP 403` with `Content-Type: application/json`, leaving the browser with a blank white screen.
6. Additionally, `app.get('*', ...)` previously caught missing files under `/assets/*` and served `index.html` (`200 OK`) instead of a genuine `404`.

---

## 2. Files Changed

- **[server/src/server.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/server.js):**
  - Added `isClientServingEnabled()` and mounted `express.static(CLIENT_DIST_DIR, { maxAge: '1h', index: false })` immediately after `securityHeadersMiddleware` and **before** `/api` CORS, rate-limiting, and API auth middleware so public static JS/CSS/icon assets are served publicly with security headers (`X-Content-Type-Options: nosniff`, CSP, HSTS) regardless of browser `Origin` headers.
  - Added a `GET`/`HEAD /assets` 404 handler after `express.static` so missing `/assets/*` files return `404` instead of falling through to `index.html`.
  - Scoped `cors(createCorsOptionsDelegate())` to `/api` routes (`app.use('/api', cors(createCorsOptionsDelegate()))`) and kept the SPA `app.get('*')` fallback for client-side routes.
- **[server/src/middleware/security.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/middleware/security.js):**
  - Added `getRequestOrigin(req)` and `createCorsOptionsDelegate()`, and updated `createCorsOptions(req)` so `/api` CORS allows non-Origin requests, explicit `ALLOWED_ORIGINS`, and verified same-origin requests (`Origin === ${req.protocol}://${req.get('host')}` behind TLS proxy `trust proxy`), while still rejecting unauthorized cross-origin requests with `403`.
  - Authentication, CSRF validation, rate limiting, and debug endpoint blocking were not weakened or bypassed.
- **[server/tests/staticAssetsProduction.test.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/staticAssetsProduction.test.js)** *(new)*:
  - Added production-mode HTTP regression tests verifying `GET /`, `GET /assets/*.css`, `GET /assets/*.js` (with `Origin` headers), `GET /timeline` SPA fallback, `404` on missing `/assets/*`, same-origin `POST /api/auth/session` login + CSRF write flow behind `Host` + `X-Forwarded-Proto: https`, `403` on evil cross-origin `/api/health`, `401` on unauthenticated writes, and `403` on `/api/hindsight/debug-memory`.

---

## 3. Verification Results

| Check | Command | Result |
| --- | --- | --- |
| Frontend Production Build | `npm run build --workspace=client` | **PASSED** (`dist/index.html` `1.10 kB`, `dist/assets/index-so0xeXL4.css` `36.96 kB`, `dist/assets/index-BXxKAurh.js` `345.50 kB`, built in 7.53s) |
| Production Static Asset & Same-Origin CORS Tests | `node --experimental-strip-types --test server/tests/staticAssetsProduction.test.js` | **PASSED (4/4)** — verified `GET /` (`200 text/html`), `GET /assets/index-so0xeXL4.css` (`200 text/css` with `Origin` header), `GET /assets/index-BXxKAurh.js` (`200` JavaScript MIME type with `Origin` header), missing `/assets/*` (`404`), `POST /api/auth/session` (`200`), protected API `401`/`403` enforcement, and `X-Forwarded-Proto` + `Host` same-origin CORS (`200`) |
| Full Server Test Suite | `npm test --workspace=server` | **PASSED (99/99 across 17 suites)** |

---

## 4. Deployment Instructions

1. Commit and push the updated backend files (`server/src/server.js`, `server/src/middleware/security.js`, and tests) to the Render-connected Git branch.
2. On Render, ensure the build command builds the frontend before starting the backend:
   ```bash
   npm ci && npm run build --workspace=client && npm run db:generate --workspace=server
   ```
   and the start command runs the unified Express server in `NODE_ENV=production` (`SERVE_CLIENT` unset or `true`, `TRUST_PROXY=1`).
3. After Render deploys, verify in browser or `curl`:
   - `GET https://compintel-ai-ymv4.onrender.com/` returns `200` `text/html`.
   - `GET https://compintel-ai-ymv4.onrender.com/assets/<built-css>` with `-H "Origin: https://compintel-ai-ymv4.onrender.com"` returns `200` `text/css`.
   - `GET https://compintel-ai-ymv4.onrender.com/assets/<built-js>` with `-H "Origin: https://compintel-ai-ymv4.onrender.com"` returns `200` with JavaScript MIME type.
   - `GET https://compintel-ai-ymv4.onrender.com/assets/nonexistent.css` returns `404`.
