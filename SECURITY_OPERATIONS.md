# CompIntel AI — Security & Operations Runbook

## 1. Implemented Security Controls

| Control | Implementation | Reference |
| :--- | :--- | :--- |
| **Fail-Closed Admin Auth** | All mutating routes (`POST/PUT/PATCH/DELETE /api/competitors`, `POST /api/events`, `POST /api/events/reconcile-hindsight`, `POST /api/competitors/:id/research`, `POST /api/intelligence/analyze`, `POST /api/intelligence/gap-analysis`, `PATCH /api/intelligence/alerts/:alertId`) enforce `requireWriteAuth` using SHA-256 constant-time comparison (`timingSafeEqualString`). | [security.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/middleware/security.js) |
| **Zero Client Secret Exposure** | Browser sessions exchange credentials once at `POST /api/auth/session` for an `HttpOnly`, `SameSite=Lax` (or HTTPS `None`), `Secure` (prod/HTTPS) session cookie (`compintel_sid`, 8h TTL) + in-memory `x-csrf-token`. Zero secrets exist in `client/src` or Vite `VITE_*` bundles. | [auth.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/routes/auth.js), [api.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/client/src/services/api.js) |
| **Strict Production Startup Gate** | `validateProductionStartupConfig()` refuses server startup in `NODE_ENV=production` if `ADMIN_API_KEY` is missing/placeholder/`< 24` chars, `DATABASE_URL` is unconfigured, `ENABLE_DEBUG_ENDPOINTS=true`, or wildcard `ALLOWED_ORIGINS='*'`. | [security.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/middleware/security.js), [server.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/server.js) |
| **Origin-Only Auth Prohibited** | `Origin`/`Referer` headers control CORS only (`createCorsOptions()` permitting `GET, POST, PUT, PATCH, DELETE, OPTIONS` strictly for `ALLOWED_ORIGINS`) and can never bypass credentials. | [security.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/middleware/security.js) |
| **SSRF-Safe External Fetching** | `safeFetchExternalUrl` enforces HTTP/HTTPS only, standard ports 80/443, rejects private/loopback/link-local/CGNAT/metadata IPv4/IPv6/NAT64/IPv4-mapped ranges, validates all DNS records + pins resolved IP to socket, manually revalidates every redirect hop (max 3), limits body size (1 MB), MIME types, and timeouts. | [safeFetchService.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/safeFetchService.js) |
| **RFC 9309 Robots Compliance** | Origin-scoped `robotsPolicyService` fetches `robots.txt` through `safeFetchExternalUrl`, combines matching user-agent groups, caches per origin (`ROBOTS_CACHE_TTL_MS`), handles failures conservatively, and blocks disallowed fetches before HTTP requests. | [robotsPolicyService.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/robotsPolicyService.js) |
| **Prompt Injection & Tool Isolation** | `enableTools: false` is default across `llmService` & agents; mutating `storeCompetitorEvent` is absent from `readOnlyToolsSchema` and requires `executionContext.authorized === true`; untrusted queries, web content, and metadata pass `sanitizeUntrustedText` / `sanitizePromptMetadata` + strict Zod-like structural schema + URL/ID allowlist validation (`schemas.js`). | [llmService.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/llmService.js), [agentTools.ts](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/tools/agentTools.ts), [schemas.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/agents/schemas.js) |
| **Rate Limiting & Payload Caps** | `express.json({ limit: '100kb' })`, general API limiter (`120 req/min`), auth login limiter (`15 req/min`), research (`10 req/min`), AI chat/analysis (`20 req/min`), multi-agent orchestration (`12 req/min`), bounded IP table (`10,000` entries), and per-competitor in-flight research lock. | [security.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/middleware/security.js), [server.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/server.js) |
| **Security Headers & Redacted Logs** | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, HSTS on prod HTTPS, `Cache-Control: no-store` on auth/debug routes, correlation `X-Request-Id`, and automatic key/connection-string redaction in [logger.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/utils/logger.js). | [logger.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/utils/logger.js) |

---

## 2. Operational Health & Monitoring Checks

- **Liveness & Diagnostics:** `GET /api/health`
  - Returns HTTP `200` with `status: 'online'`, `readiness: 'ready' | 'degraded'`, `database`, `researchProvider`, `groqConfigured`, `hindsightCloud`, `hindsightSync`, and `uptimeSeconds` (without exposing keys or stacks).
- **Load Balancer Readiness Probe:** `GET /api/ready`
  - Executes `SELECT 1` against PostgreSQL and verifies `ADMIN_API_KEY` in `production`. Returns HTTP `200` (`ready`) or `503` (`not_ready`).
- **Hindsight Reconciliation Visibility:**
  - `hindsightSync` counts (`pending`, `synced`, `failed`, `unconfigured`) appear in `/api/health`.
  - Authenticated operators can retry unsynced PostgreSQL events via `POST /api/events/reconcile-hindsight`.

---

## 3. Operational Limitations & Key Rotation

- **In-Memory Session & Rate-Limit Stores:** `sessionStore` and `createRateLimiter` live in Node.js process memory. Under **single-instance** deployment this works reliably; horizontal multi-instance scaling would require sticky sessions or Redis-backed session/rate-limit stores (see [PRODUCTION_DEPLOYMENT_GUIDE.md](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/PRODUCTION_DEPLOYMENT_GUIDE.md)).
- **Key Rotation:** Updating `ADMIN_API_KEY` in production immediately invalidates prior active cookies/keys upon server restart (or session expiry after 8 hours). Always generate ≥24-char cryptographic keys (`node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`).
- **Incident Response:** Use the `requestId` returned in API error payloads (`X-Request-Id` header + JSON `requestId` field) to trace matching structured JSON log entries in stdout/stderr without exposing internal stack traces to end users.
