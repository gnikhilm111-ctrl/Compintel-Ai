# CompIntel AI — Environment Variables Reference

**CRITICAL SECURITY RULE:**  
Never place server credentials (`ADMIN_API_KEY`, `DATABASE_URL`, `TEST_DATABASE_URL`, `GROQ_API_KEY`, `TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY`, `HINDSIGHT_API_KEY`) in `client/.env`, Vite `VITE_*` variables, or version control. Any `VITE_*` variable is statically embedded into the public browser bundle.

---

## 1. Server Environment Variables (`server/.env`)

Template: [server/.env.example](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/.env.example)

| Variable | Required in Production? | Default | Purpose & Validation Rules |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | **Yes** (`production`) | `development` | Enables fail-closed startup checks, JSON structured logs, `Secure` cookies, production error sanitization, and permanent disabling of debug endpoints. |
| `PORT` | Optional | `5000` | HTTP listening port for Express. |
| `DATABASE_URL` | **Yes** | *(none)* | Canonical PostgreSQL connection URI used at runtime (`PrismaClient`). For Supabase, use the Session Pooler (port `5432`, `?sslmode=require`) or Transaction Pooler (port `6543` with `?pgbouncer=true&sslmode=require`). Must start with `postgresql://` or `postgres://`. |
| `DIRECT_URL` | **Yes** (for Prisma CLI) | *(none)* | Direct / Session PostgreSQL connection URI (`directUrl = env("DIRECT_URL")` in `schema.prisma`) used by Prisma migrations (`db:deploy`, `db:migrate`). Set to Supabase Session Pooler or direct PostgreSQL on port `5432` (`?sslmode=require`). |
| `TEST_DATABASE_URL` | Test only | *(none)* | Isolated PostgreSQL connection URI for `npm run test:pg --workspace=server`. Must point to a separate test database and differ from `DATABASE_URL`. |
| `ADMIN_API_KEY` | **Yes** (min 24 chars) | *(none)* | Server-side admin secret used to mint `HttpOnly` sessions (`POST /api/auth/session`) and authorize `x-api-key` / `Bearer` API writes. Production startup fails closed if unset, placeholder, or `< 24` chars. |
| `ALLOWED_ORIGINS` | Conditional | Dev: `http://localhost:5173,http://127.0.0.1:5173`; Prod: `[]` | Comma-separated origin allowlist for browser CORS (e.g., `https://app.example.com`). Wildcards (`*`) are rejected at runtime and fail production startup. Optional if serving SPA same-origin with `SERVE_CLIENT=true`. |
| `TRUST_PROXY` | Recommended behind TLS proxy | Prod: `1`; Dev: unset | Passed to Express `app.set('trust proxy', ...)` so `req.ip` (rate limiting) and `req.secure` (`Secure` cookies, HSTS) honor `X-Forwarded-*` behind Nginx/ALB/Render/Fly/Railway. Set `false`/`0` if exposed directly without a proxy. |
| `COOKIE_SAME_SITE` | Optional | `Lax` | Session cookie policy: `Lax` (same-origin / unified hosting), `Strict`, or `None` (split frontend+backend origins; requires HTTPS + explicit `ALLOWED_ORIGINS`). |
| `SERVE_CLIENT` | Optional | Auto-on in prod if `client/dist/index.html` exists (`false` disables) | Serves compiled `client/dist` static assets and React Router SPA fallback directly from Express. |
| `LOG_FORMAT` | Optional | Prod: `json`; Dev: `text` | Controls [logger.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/utils/logger.js) format (`json` \| `text`). Credentials are redacted in both modes. |
| `ENABLE_DEBUG_ENDPOINTS` | Forbidden (`false`) | `false` | `/api/hindsight/debug-memory` is hard-disabled in `production`. In development, `true` still requires valid admin credentials. |
| `GROQ_API_KEY` | Recommended | *(none)* | Official Groq SDK credential (`groq-sdk`). Without it, AI endpoints run deterministic non-fabricated fallbacks (`llm_unconfigured` / local summary). |
| `GROQ_MODEL` | Optional | `openai/gpt-oss-120b` | Preferred Groq chat-completion model ID (falls back to `openai/gpt-oss-20b` on `404` / transient errors). |
| `GROQ_TIMEOUT_MS` | Optional | `25000` | Per-request Groq SDK timeout in milliseconds (clamped `3000`–`60000`, `maxRetries: 0`). |
| `RESEARCH_PROVIDER` | Optional | *(auto-detect)* | Pin search provider (`tavily` \| `brave`). Leave empty to auto-select the first configured provider. |
| `TAVILY_API_KEY` | Recommended (or Brave) | *(none)* | Tavily Search API key used by [researchProviderService.js](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/researchProviderService.js). |
| `BRAVE_SEARCH_API_KEY` | Recommended (or Tavily) | *(none)* | Brave Web Search API subscription token. |
| `RESEARCH_MAX_QUERIES` | Optional | `4` | Max search queries per live research run (clamped `1`–`8`). |
| `RESEARCH_MAX_RESULTS_PER_QUERY` | Optional | `5` | Max search results accepted per query (clamped `1`–`10`). |
| `RESEARCH_MAX_PAGES_FETCH` | Optional | `6` | Max unique pages fetched via `safeFetchExternalUrl` + `robotsPolicyService` per run (clamped `1`–`15`). |
| `RESEARCH_TIMEOUT_MS` | Optional | `8000` | Per-request timeout for search API calls and fetched source pages (clamped `1000`–`20000`). |
| `ROBOTS_CACHE_TTL_MS` | Optional | `900000` (15m) | Origin-scoped `robots.txt` cache lifetime in milliseconds. |
| `ROBOTS_TIMEOUT_MS` | Optional | `5000` | Timeout for `robots.txt` retrieval via `safeFetchExternalUrl`. |
| `HINDSIGHT_API_KEY` | Optional | *(none)* | Hindsight Cloud API key for optional semantic recall/retain memory layer. Structured records remain canonical in PostgreSQL even if unset or unavailable. |
| `HINDSIGHT_BASE_URL` | Optional | `https://api.hindsight.vectorize.io` | Hindsight Cloud base URL. |
| `HINDSIGHT_BANK_ID` | Optional | `compintel-memory` | Target Hindsight vector memory bank ID. |

---

## 2. Client Build Variables (`client/.env`, Optional)

Template: [client/.env.example](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/client/.env.example)

| Variable | Required? | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `VITE_API_BASE_URL` | Only for split static CDN hosting | `/api` | Public origin of the Express backend (e.g., `https://api.compintel.example.com`). Leave empty when Express serves `client/dist` or Vite proxies `/api` locally. |
