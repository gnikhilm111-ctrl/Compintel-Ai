# CompIntel AI — Phase 2.1 Completion Report: Crawling Compliance & Research Hardening

**Completion Date:** 2026-12-16  
**Scope:** Phase 2.1 — Centralized `robots.txt` compliance, `liveResearchService.js` integration, expanded safe-fetch & robots regression coverage, and truthful research telemetry. No Phase 3 features or UI redesign were started.

---

## 1. Robots Policy Architecture

Created [`server/src/services/robotsPolicyService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/robotsPolicyService.js) exporting `createRobotsPolicyService`, `robotsPolicyService`, `parseRobotsTxt`, `evaluateRobotsRules`, and `isMalformedRobotsTxt`:

1. **SSRF-Safe Retrieval:** Every `<origin>/robots.txt` request is executed strictly through `safeFetchExternalUrl` (with `allowedContentTypes: ['text/plain']` and `ROBOTS_TIMEOUT_MS`, default `5000ms`), ensuring protocol checks, DNS/IP blocklists, IP pinning, and redirect revalidation apply identically to `robots.txt` fetches.
2. **RFC 9309 Rule Parsing & Matching:**
   - Strips `#` comments and groups consecutive `User-agent` directives.
   - Prefers rules matching `CompIntel-AI-Research` (`USER_AGENT_TOKEN`) before falling back to `User-agent: *`.
   - Evaluates `Allow` and `Disallow` rules supporting `*` wildcards and `$` end-anchors; longest matching pattern wins (with `Allow` winning ties). Empty `Disallow:` allows all paths.
3. **Strict Origin Isolation:** Policies are fetched, cached, and evaluated strictly per `urlObj.origin`; rules from one origin are never applied to another.

---

## 2. Cache Behavior & Conservative Failure Handling

- **Origin-Scoped Caching:** Parsed policies are cached in an origin-keyed `Map` with configurable TTL (`ROBOTS_CACHE_TTL_MS`, default `900000` ms / 15 min) and concurrent in-flight request deduplication (`inFlight` `Map`) so a research run fetches `<origin>/robots.txt` at most once across multiple discovered URLs from the same origin.
- **Conservative Failure Handling:**
  - `200..299` valid `robots.txt`: parsed and enforced (`policyStatus: 'loaded'`).
  - `404` / `410`: no `robots.txt` published per RFC 9309 (`policyStatus: 'not_found'`, `defaultAllow: true`).
  - `401`, `403`, `429`, `5xx`: treated as unavailable (`policyStatus: 'unavailable'`, `defaultAllow: false`, cached up to 5 min) — **crawling disallowed conservatively**.
  - `200` HTML/binary/invalid body (`isMalformedRobotsTxt`): treated as malformed (`policyStatus: 'malformed'`, `defaultAllow: false`) — **crawling disallowed conservatively**.
  - Network failures, timeouts, DNS errors, unsupported MIME types, or SSRF-blocked redirects: treated as unreachable (`policyStatus: 'unreachable'`, `defaultAllow: false`) — **crawling disallowed conservatively**.

---

## 3. Research Pipeline Integration & Telemetry

Updated `liveResearchService.researchCompetitor` ([`server/src/services/liveResearchService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/liveResearchService.js)):

- **Pre-Fetch Compliance Gate:** Calls `activeRobotsPolicy.canFetch(src.url)` before every page fetch. Disallowed URLs are **never** passed to `fetchFn`.
- **Accurate Classification & Snippet Handling:**
  - Disallowed URLs record `robotsStatus: 'robots_disallowed'` and increment `sourcesBlockedByRobots`.
  - If the search provider returned a usable snippet (`>= 15` chars), `accessStatus` remains `'snippet_only'` (and `validateExtractedResearchEvent` enforces `evidenceQuality: 'snippet_only'`, `extractionStatus: 'snippet_only'` — never `'full_page'`); otherwise `accessStatus` is `'robots_disallowed'` (never `'inaccessible'` or `'fetched'`).
  - If all discovered sources are blocked by `robots.txt` with no usable snippets, the pipeline returns `status: 'robots_disallowed'`.
- **Truthful Telemetry Returned on Every Run:**
  - `sourcesDiscovered`
  - `sourcesRejectedUnsafe`
  - `sourcesBlockedByRobots`
  - `pagesAttempted`
  - `sourcesFetched` / `pagesFetched`
  - `pagesInaccessible`
  - `extractedCount` / `eventsExtracted`
  - `rejectedInvalidCount` / `eventsRejectedByValidation`
  - `skippedDuplicatesCount` / `duplicatesSkipped`
  - `newEventsIndexed`

---

## 4. New Security & Compliance Tests

- **Created [`server/tests/robotsPolicy.test.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/robotsPolicy.test.js) (5 tests):**
  1. `User-agent` precedence (`CompIntel-AI-Research` vs `*`), `Allow`/`Disallow`, `*` wildcards, `$` end-anchors, and tie-breaking.
  2. Origin-scoped caching, single fetch per origin during multi-page lookups, cache expiration, and origin isolation.
  3. Conservative failure handling (`503`, `403`, malformed HTML `200`, network errors) vs `404` handling.
  4. `robots.txt` routing through `safeFetchExternalUrl` blocking redirects to `169.254.169.254`.
  5. End-to-end `liveResearchService` integration verifying disallowed URLs are never fetched, `robots.txt` is fetched once per origin, snippets remain `snippet_only` even when mocked LLM claims `full_page`, and all telemetry counters match.
- **Expanded [`server/tests/safeFetch.test.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/safeFetch.test.js) (7 tests):**
  - Added single private IP DNS test (`10.20.30.40`), mixed public+blocked DNS test, redirect to hostname resolving to `127.0.0.1`, multi-hop (`2` hops) redirect + loop rejection, oversized `Content-Length` header + streaming overflow, and separate `CONNECT_TIMEOUT` + `REQUEST_TIMEOUT` tests.

---

## 5. Files Changed

### Created
- [`server/src/services/robotsPolicyService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/robotsPolicyService.js)
- [`server/tests/robotsPolicy.test.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/robotsPolicy.test.js)
- [`PHASE_2_1_COMPLETION_REPORT.md`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/PHASE_2_1_COMPLETION_REPORT.md)

### Modified
- [`server/src/services/liveResearchService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/liveResearchService.js)
- [`server/.env.example`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/.env.example) & [`README.md`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/README.md) (documented `ROBOTS_CACHE_TTL_MS` and `ROBOTS_TIMEOUT_MS`)
- [`server/tests/safeFetch.test.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/safeFetch.test.js)
- [`server/tests/phase2_research.test.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/phase2_research.test.js) (updated `mockFetch` fixtures to serve `/robots.txt` `200 text/plain`)

---

## 6. Test & Build Results

- **Server Automated Test Suite (`npm test --workspace=server`):** **47/47 tests passing** across **8 suites** (`0` failed, `0` skipped, duration `1836.65ms`):
  - `Phase 2.1: robots.txt Compliance & Research Hardening` (`robotsPolicy.test.js`): 5 passed
  - `SSRF-Safe External Fetch Service` (`safeFetch.test.js`): 7 passed
  - `Phase 2: Research Provider, Content Extraction, AI Extraction & Deduplication` (`phase2_research.test.js`): 6 passed
  - `Live Research Service Asynchronous Handling & Resilience` (`liveResearch.test.js`): 4 passed
  - `Phase 1.1 Security Remediation Regression Suite` (`phase1_1_remediation.test.js`): 6 passed
  - `Phase 1 Final Security & Reliability Audit Tests` (`securityAudit.test.js`): 7 passed
  - `CompIntel AI API Integration & Security Tests` (`api.test.js`): 8 passed
  - `Validation & URL Safety` (`validation.test.js`): 4 passed
- **Frontend Production Build (`npm run build --workspace=client`):** **Passed** (`exit 0`, `1482` modules transformed, built in `7.15s`, `dist/assets/index-C0526RB_.js`).

---

## 7. Remaining Limitations

1. **No Live External Network Verification:** All SSRF, `robots.txt`, provider, and extraction tests used mocked DNS lookups and mocked HTTP transports (real live external websites, Tavily/Brave APIs, and Groq API were not called without live credentials/external network testing).
2. **`Crawl-delay` Directive:** `robotsPolicyService.js` recognizes `Crawl-delay` as a valid directive line (so it is not flagged malformed), but does not enforce multi-second per-origin sleep delays between fetches; instead `RESEARCH_MAX_PAGES_FETCH` caps total pages per run.
3. **In-Memory `robots.txt` Cache:** Cache is process-local (cleared on restart); multi-instance deployments would share cache only if moved to Redis in a future phase.
4. **Persistence & Synthetic Dataset:** Unchanged from Phase 2 (synthetic dataset competitors and Hindsight/ephemeral local memory store pending Phase 3).
