# CompIntel AI — Production Environment Variable Checklist

> **CRITICAL RULE:** Never place server secrets in `client/.env`, any `VITE_*` variable, browser storage, logs, or Git commits. All files matching `.env` / `.env.*` are ignored by [.gitignore](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/.gitignore).

---

## 1. Mandatory Server Variables (Fail-Closed in `NODE_ENV=production`)

Enforced on startup by `validateProductionStartupConfig()` in [security.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/middleware/security.js#L76-L125) and [schema.prisma](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/prisma/schema.prisma):

| Variable | Current Workspace Status | Production Requirement | Validation / Notes |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | `[MISSING]` (defaults to `development`) | `production` | Enables fail-closed startup checks, JSON structured logs, `Secure` session cookies, sanitized 500 responses, HSTS (when HTTPS), and hard-disables debug endpoints. |
| `DATABASE_URL` | `[CONFIGURED]` | `postgresql://...` or `postgres://...` | Runtime Prisma URI. On Supabase, use Transaction Pooler (port `6543`, `?pgbouncer=true&sslmode=require`) or Session Pooler (port `5432`, `?sslmode=require`). |
| `DIRECT_URL` | `[CONFIGURED]` | `postgresql://...` (direct / session port `5432`) | Required by `directUrl = env("DIRECT_URL")` in [schema.prisma](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/prisma/schema.prisma#L10) for `prisma migrate deploy` and `prisma migrate status`. |
| `ADMIN_API_KEY` | `[MISSING]` (**HARD BLOCKER**) | Random secret, **>= 24 chars** | Required to start in `NODE_ENV=production`, establish `HttpOnly` sessions (`POST /api/auth/session`), and authorize `x-api-key` / `Bearer` writes. Placeholder/weak values (`changeme`, `admin`, `secret`, etc.) are rejected. |

---

## 2. Hosting, CORS, Cookie & Security Controls

| Variable | Default | Unified Hosting (Option A) | Split CDN + API (Option B) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `PORT` | `5000` | Platform-assigned or `5000` | Platform-assigned or `5000` | Express listening port. |
| `SERVE_CLIENT` | Auto-on in `production` if `client/dist/index.html` exists | `true` | `false` | Serves `client/dist` static files and React Router SPA fallback. |
| `ALLOWED_ORIGINS` | Dev: localhost `5173`; Prod: `[]` | Optional / same origin | `https://app.your-domain.com` | Comma-separated origin allowlist. Wildcards (`*`) fail production startup. |
| `TRUST_PROXY` | Prod: `1`; Dev: unset | `1` (behind TLS proxy) | `1` (behind TLS proxy) | Required so `req.ip` rate limiting and `X-Forwarded-Proto` (`Secure` cookies, HSTS) work accurately behind reverse proxies. |
| `COOKIE_SAME_SITE` | `Lax` | `Lax` | `None` | `None` requires HTTPS on both frontend and backend plus explicit `ALLOWED_ORIGINS`. |
| `ENABLE_DEBUG_ENDPOINTS` | `false` | `false` (**must not be `true`**) | `false` (**must not be `true`**) | Production startup exits `1` if set to `true`. |
| `LOG_FORMAT` | Prod: `json`; Dev: `text` | `json` | `json` | Structured single-line JSON logging with secret redaction. |

---

## 3. AI, Live Research & Memory Provider Keys (Server-Side Only)

| Variable | Current Workspace Status | Required? | Purpose & Behavior When Missing |
| :--- | :--- | :--- | :--- |
| `GROQ_API_KEY` | `[MISSING]` | **Recommended** (Required for live AI) | Official `groq-sdk` key (`GROQ_MODEL` defaults to `openai/gpt-oss-120b`, fallback `openai/gpt-oss-20b`). Missing -> deterministic non-fabricated fallback (`llm_unconfigured`). |
| `GROQ_MODEL` | Default `openai/gpt-oss-120b` | Optional | Primary Groq chat-completion model ID permitted on the Groq account. |
| `GROQ_TIMEOUT_MS` | Default `25000` | Optional | Clamped `3000`–`60000` ms (`maxRetries: 0`). |
| `TAVILY_API_KEY` | `[MISSING]` | **Recommended** (Tavily or Brave required for live search) | Tavily Search API key (`https://api.tavily.com/search`). |
| `BRAVE_SEARCH_API_KEY` | `[MISSING]` | **Recommended** (Brave or Tavily required for live search) | **Exact variable name is `BRAVE_SEARCH_API_KEY`** (not `BRAVE_API_KEY`). |
| `RESEARCH_PROVIDER` | Auto-detect | Optional | Force `tavily` or `brave`; leave blank to auto-select the configured key. |
| `HINDSIGHT_API_KEY` | `[MISSING]` | Optional | Enables Hindsight Cloud vector memory retain/recall. PostgreSQL remains canonical if missing/unavailable. |
| `HINDSIGHT_BASE_URL` | `https://api.hindsight.vectorize.io` | Optional | Hindsight Cloud endpoint. |
| `HINDSIGHT_BANK_ID` | `compintel-memory` | Optional | Target Hindsight vector memory bank. |
| `HINDSIGHT_TIMEOUT_MS` | `8000` | Optional | Bounded timeout (clamped `500`–`30000` ms) for Hindsight requests. |

---

## 4. Client Build Variable (`client/.env` — Build Time Only)

| Variable | Current Status | Required? | Notes |
| :--- | :--- | :--- | :--- |
| `VITE_API_BASE_URL` | Unset (uses `/api`) | Split CDN hosting only | Leave empty for unified Express hosting or Vite dev proxy. Set to `https://api.your-domain.com` before `npm run build --workspace=client` for split hosting. |

---

## 5. Research & Robots Tuning Defaults (Optional)

- `RESEARCH_MAX_QUERIES=4` (clamped `1`–`8`)
- `RESEARCH_MAX_RESULTS_PER_QUERY=5` (clamped `1`–`10`)
- `RESEARCH_MAX_PAGES_FETCH=6` (clamped `1`–`15`)
- `RESEARCH_TIMEOUT_MS=8000` (clamped `1000`–`20000`)
- `ROBOTS_CACHE_TTL_MS=900000` (15 minutes)
- `ROBOTS_TIMEOUT_MS=5000`
- `TEST_DATABASE_URL=` *(Isolated local/test DB only for `npm run test:pg --workspace=server`; never set to production or Supabase dev DB)*

---

## 6. Pre-Launch Verification Commands

```powershell
# 1. Generate strong ADMIN_API_KEY (24+ bytes hex = 48 chars)
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"

# 2. Verify schema, migrations, server tests, and client bundle
npm run db:validate --workspace=server
cd server; npx prisma migrate status --schema=prisma/schema.prisma; cd ..
npm test --workspace=server
npm run build --workspace=client

# 3. Verify server readiness after setting production env vars
# Expect HTTP 200: {"success":true,"status":"ready","checks":{"database":"connected","adminAuth":"configured"}}
```
