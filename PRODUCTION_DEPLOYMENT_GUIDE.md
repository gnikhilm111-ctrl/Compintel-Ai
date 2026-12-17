# CompIntel AI — Production Deployment Guide

## 1. Recommended Production Architecture

CompIntel AI is a full-stack application and **cannot** run on frontend-only static hosting (such as static-only Vercel, Netlify, or S3) because authentication sessions, CSRF validation, PostgreSQL persistence, SSRF-safe page fetching, `robots.txt` compliance, and all AI/search API keys execute server-side in Express:

1. **React/Vite Single-Page Application** (`client/dist`)
2. **Node.js 24 / Express API & Multi-Agent Runtime** ([server.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/server.js))
3. **Managed PostgreSQL / Supabase PostgreSQL** (canonical relational store via Prisma 6.19.3)
4. **Server-Side External Providers:** Groq LLM (`groq-sdk`), Tavily or Brave Search API, and optional Hindsight Cloud Vector Memory

### Option A — Unified Single-Origin Service (Recommended Initial Deployment)
Run **1 Node.js 24 Express instance** behind a TLS reverse proxy (Render, Railway, Fly.io, Nginx, Caddy, or AWS ECS/ALB) serving `client/dist` directly:
- **Backend start command:** `npm start` (executes `node --experimental-strip-types src/server.js` inside `server/`)
- **SPA static & fallback routing:** Automatic in `NODE_ENV=production` when `client/dist/index.html` exists (or explicitly `SERVE_CLIENT=true`). Unknown non-`/api/*` routes serve `client/dist/index.html` for React Router deep links (verified directly on `/timeline`).
- **Session & CORS simplicity:** Frontend uses relative `/api` requests (`VITE_API_BASE_URL` unset), `COOKIE_SAME_SITE=Lax` works over HTTPS on a single origin, and `ALLOWED_ORIGINS` is optional.

### Option B — Split Frontend CDN + Backend API Service
Host `client/dist` on a static CDN/edge host and Express on a dedicated Node.js 24 host:
- **Client build-time env:** Export `VITE_API_BASE_URL=https://api.your-domain.com` before running `npm run build --workspace=client`.
- **Backend runtime env:** Set `SERVE_CLIENT=false`, `ALLOWED_ORIGINS=https://app.your-domain.com` (no `*` wildcards), `TRUST_PROXY=1`, and `COOKIE_SAME_SITE=None` (requires HTTPS on both origins so `Secure` cookies are accepted).

---

## 2. Database & Supabase Configuration

1. **Connection Strings (Server-Side Only):**
   - `DATABASE_URL`: Runtime pooled connection (for Supabase, Transaction Pooler port `6543` with `?pgbouncer=true&sslmode=require`, or Session Pooler port `5432` with `?sslmode=require`).
   - `DIRECT_URL`: Direct/Session connection for Prisma CLI migrations (`directUrl = env("DIRECT_URL")` in [schema.prisma](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/prisma/schema.prisma#L7-L11); Supabase Session Pooler port `5432` with `?sslmode=require`).
2. **Database Hardening (Supabase):**
   - Keep Row-Level Security (`rls_enabled = true`, 0 permissive policies) active across all `public` tables, keep `anon`/`authenticated` `public` schema/table/default privileges revoked, and disable the unused Supabase Data API in **Project Settings → Data API** since Express accesses PostgreSQL exclusively as `postgres`.
3. **Controlled Migration Workflow:**
   ```bash
   npm run db:validate --workspace=server
   npm run db:generate --workspace=server
   npm run db:deploy --workspace=server
   ```
   See [DATABASE_DEPLOYMENT_GUIDE.md](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/DATABASE_DEPLOYMENT_GUIDE.md) for backup and restore procedures. Never run `prisma migrate reset` or `prisma db push` in staging or production.

---

## 3. Step-by-Step Build & Launch

### Prerequisites
- **Node.js 24+** (`--experimental-strip-types` executes TypeScript agent/tool files natively)
- **PostgreSQL 15+ / Supabase PostgreSQL** with SSL/TLS enabled

### 1. Clean Dependency Install
```bash
npm ci
```

### 2. Configure Production Environment
Populate server environment variables via your hosting platform's secret manager (or local `server/.env` outside Git — see [PRODUCTION_ENV_CHECKLIST.md](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/PRODUCTION_ENV_CHECKLIST.md)):
- `NODE_ENV=production`
- `DATABASE_URL` and `DIRECT_URL`
- `ADMIN_API_KEY` (minimum 24 random characters: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`)
- `ENABLE_DEBUG_ENDPOINTS=false`
- `TRUST_PROXY=1` (behind TLS proxy)
- `SERVE_CLIENT=true` (Option A) or `ALLOWED_ORIGINS` + `COOKIE_SAME_SITE=None` + `SERVE_CLIENT=false` (Option B)
- `GROQ_API_KEY`, `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY`, and optionally `HINDSIGHT_API_KEY`

### 3. Build Frontend Bundle
```bash
# Option A (unified origin): leave VITE_API_BASE_URL unset
# Option B (split CDN): export VITE_API_BASE_URL=https://api.your-domain.com
npm run build --workspace=client
```
Confirm `client/dist/index.html` and `client/dist/assets/*.js` contain no server credentials or development URLs.

### 4. Deploy Database Migrations & Start Backend
```bash
npm run db:validate --workspace=server
npm run db:deploy --workspace=server
npm start
```
In `NODE_ENV=production`, `validateProductionStartupConfig()` in [security.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/middleware/security.js#L76-L125) fails closed (`exit 1`) if `ADMIN_API_KEY` is missing/weak/`< 24` chars, `DATABASE_URL` is invalid, `ENABLE_DEBUG_ENDPOINTS=true`, or `ALLOWED_ORIGINS` contains `*`.

---

## 4. Health & Readiness Verification

- **Readiness probe:** `GET /api/ready` (exempt from general rate limiting)
  - Returns **HTTP `200`** (`status: "ready"`, `checks: { database: "connected", adminAuth: "configured" }`).
  - Returns **HTTP `503`** (`status: "not_ready"`) if PostgreSQL is unreachable or `ADMIN_API_KEY` is missing in production.
- **Dependency & telemetry check:** `GET /api/health`
  - Reports `database`, `groqConfigured`, `researchProvider`, `hindsightCloud`, `hindsightSync`, and `uptimeSeconds` without exposing credentials.

---

## 5. Operational Constraints & Scaling Notes

- **Single-instance design:** Admin `HttpOnly` sessions (`sessionStore`), rate limiters (`createRateLimiter`), `robotsPolicyService` cache, and per-competitor research/analysis concurrency locks (`activeResearchCompetitors`, `activeAnalysisCompetitors`) reside in Node process memory. Run **1 backend instance** initially (or use sticky routing / Redis backing before scaling horizontally).
- **Graceful shutdown:** [server.js](file:///C:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/server.js#L263-L282) handles `SIGINT` and `SIGTERM`, stops accepting new HTTP connections, and disconnects Prisma cleanly (10s timeout guard).
- **Provider settings:** Groq SDK runs with `maxRetries: 0` and bounded `GROQ_TIMEOUT_MS` (default `25000` ms, clamped `3000`–`60000` ms) to prevent retry amplification; auth/rate-limit errors (`401`/`403`/`429`) fail fast without secondary model retries.
