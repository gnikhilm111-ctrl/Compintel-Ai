# CompIntel AI — Phase 2 Completion Report: Real Competitor Research Engine

**Completion Date:** 2026-12-16  
**Scope:** Phase 2 — SSRF-safe external fetching, search-provider abstraction, profile-driven competitor research, untrusted-input-hardened AI event extraction, provenance-preserving deduplication, and API integration. No database expansion, multi-agent orchestration, or unrelated UI redesign was started.

---

## 1. Architecture and Implementation Overview

Phase 2 replaces the unconfigured stub in `liveResearchService.js` with a complete, modular pipeline:

1. **SSRF-Safe Network Gateway ([`safeFetchService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/safeFetchService.js)):** Every outbound HTTP/HTTPS request—both search API calls and discovered source page fetches—passes through `safeFetchExternalUrl`.
2. **Search-Provider Abstraction ([`researchProviderService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/researchProviderService.js)):** Decouples discovery from vendor APIs, supporting Tavily (`TAVILY_API_KEY`) and Brave Search (`BRAVE_SEARCH_API_KEY`) strictly from server-side environment variables.
3. **Content Extraction & URL Normalization ([`contentExtractor.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/utils/contentExtractor.js)):** Strips scripts/styles/navigation, respects `<meta name="robots" content="noindex">`, extracts page titles and publication dates, and normalizes URLs (stripping `utm_*`, `fbclid`, `gclid`, fragments, trailing slashes).
4. **Competitor Research & AI Extraction ([`liveResearchService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/liveResearchService.js)):** Builds focused queries across 8 intelligence areas, deduplicates URLs, fetches pages safely, extracts structured events via `llmService.generateCompletion` (`enableTools: false`), validates every field against `validateExtractedResearchEvent` (including matching `sourceUrl` to an actually retrieved source), and indexes deduplicated events into [`hindsightMemoryService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/hindsightMemoryService.js).

---

## 2. Files Created and Modified

### Created
- [`server/src/services/safeFetchService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/safeFetchService.js) — `safeFetchExternalUrl`, `validateExternalUrlSyntax`, `isBlockedIp`, `isBlockedIpv4`, `isBlockedIpv6`, `isSupportedContentType`
- [`server/src/services/researchProviderService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/researchProviderService.js) — `createTavilyProvider`, `createBraveProvider`, `resolveResearchProvider`, `getResearchProviderStatus`, `normalizePublishedDate`
- [`server/src/utils/contentExtractor.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/utils/contentExtractor.js) — `extractTextFromResponse`, `normalizeUrlForDedupe`
- [`server/tests/safeFetch.test.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/safeFetch.test.js) — 7 isolated SSRF security tests (mocked DNS + mocked HTTP transport)
- [`server/tests/phase2_research.test.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/phase2_research.test.js) — 6 Phase 2 pipeline, provider, extraction, schema validation, deduplication, and API tests
- [`PHASE_2_COMPLETION_REPORT.md`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/PHASE_2_COMPLETION_REPORT.md) — this report

### Modified
- [`server/src/services/liveResearchService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/liveResearchService.js) — Implemented `buildCompetitorResearchQueries`, `validateExtractedResearchEvent`, provider discovery, URL deduplication, `safeFetchExternalUrl` page fetching, `full_page` vs `snippet_only` provenance enforcement, and URL + semantic deduplication with evidence upgrade support.
- [`server/src/services/hindsightMemoryService.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/services/hindsightMemoryService.js) — Preserved provenance metadata (`sourceTitle`, `publicationDate`, `eventDate`, `evidenceExcerpt`, `evidenceQuality`, `extractionStatus`, `strategicImplications`), updated `pickCanonicalMemory` to prefer `full_page` over `snippet_only`, and avoided inventing missing dates.
- [`server/src/routes/competitors.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/src/routes/competitors.js) — Mapped `rate_limited` (`429`) and `provider_error`/`timeout` (`502`) statuses cleanly while preserving full `data` telemetry.
- [`client/src/pages/CompetitorProfile.jsx`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/client/src/pages/CompetitorProfile.jsx) — Displayed `Sources Discovered` and `Pages Fetched` alongside `New Events Indexed` and `Duplicates Prevented` in the existing research feedback card.
- [`server/.env.example`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/.env.example) & [`README.md`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/README.md) — Documented `RESEARCH_PROVIDER`, `TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY`, `RESEARCH_MAX_QUERIES`, `RESEARCH_MAX_RESULTS_PER_QUERY`, `RESEARCH_MAX_PAGES_FETCH`, and `RESEARCH_TIMEOUT_MS`.
- [`server/tests/liveResearch.test.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/liveResearch.test.js) & [`server/tests/securityAudit.test.js`](file:///c:/Users/NIKHIL/OneDrive/Desktop/Compintel-Ai/server/tests/securityAudit.test.js) — Updated unconfigured status expectation (`'unavailable'` -> `'unconfigured'`) and added `evidenceExcerpt` / valid `source` URL to existing Phase 1 mock fixtures to satisfy strict Phase 2 schema checks.

---

## 3. Research-Provider Configuration

All credentials are read strictly from server-side environment variables (never exposed to `client/`):

| Variable | Default / Options | Purpose |
| :--- | :--- | :--- |
| `RESEARCH_PROVIDER` | Auto-detect (`tavily` \| `brave`) | Explicitly selects search provider |
| `TAVILY_API_KEY` | *(empty)* | API key for Tavily Search (`https://api.tavily.com/search`) |
| `BRAVE_SEARCH_API_KEY` | *(empty)* | API key for Brave Search (`https://api.search.brave.com/res/v1/web/search`) |
| `RESEARCH_MAX_QUERIES` | `4` (clamped `1..8`) | Max focused queries per research run |
| `RESEARCH_MAX_RESULTS_PER_QUERY` | `5` (clamped `1..10`) | Max search results per query |
| `RESEARCH_MAX_PAGES_FETCH` | `6` (clamped `1..15`) | Max unique pages fetched per run |
| `RESEARCH_TIMEOUT_MS` | `8000` (clamped `1000..20000`) | Request deadline per external call |

Missing credentials return `status: 'unconfigured'` with `newEventsIndexed: 0` and zero fabricated results.

---

## 4. Safe-Fetch Security Design & Enforced Protections

### Implemented and Tested (Verified via Mocked DNS + Mocked Transport in `safeFetch.test.js`)
- **Protocol & Port Restrictions:** Only `http:` and `https:` on default/`80`/`443` ports; embedded `user:pass@` credentials rejected.
- **Hostname & IP Blocklist:** Rejects `localhost`, `*.localhost`, `*.local`, `*.internal`, `*.localdomain`, `*.arpa`, single-label hostnames, numeric/decimal host tricks (`2130706433`), loopback (`127.0.0.0/8`, `::1`), private IPv4 (`10/8`, `172.16/12`, `192.168/16`), CGNAT (`100.64/10`), link-local / cloud metadata (`169.254.0.0/16`, `169.254.169.254`, `metadata.google.internal`), IPv6 ULA (`fc00::/7`), IPv6 link-local (`fe80::/10`), multicast, and IPv4-mapped / NAT64 IPv6 (`::ffff:127.0.0.1`, `::ffff:169.254.169.254`, `64:ff9b::169.254.169.254`).
- **Pre-Connection DNS & Rebinding Defense:** Calls `dns.lookup(hostname, { all: true, verbatim: true })`, rejects if ANY returned IP is blocked, and pins the validated IP in `http.request`/`https.request`'s custom `lookup` callback while preserving TLS `servername` (SNI).
- **Manual Redirect Revalidation:** Sets manual redirect handling (`maxRedirects = 3`) and re-runs full URL syntax + DNS + IP validation on every `Location` hop.
- **Resource & MIME Controls:** Restricts `Content-Type` to HTML/XHTML/text/XML/RSS/Atom/JSON, enforces streaming `maxBytes` (`1 MB`), and enforces connect/total timeouts without leaking internal network details in errors.

### Documented / Not Verified Against Live External Network
- Live TLS/HTTP handshakes against real public websites, real Tavily/Brave endpoints, and real Groq extraction were not executed in this offline/keyless environment; runtime behavior with live API keys requires configuring `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY` plus `GROQ_API_KEY`.
- `robots.txt` file fetching is not automatically performed per domain; page-level `<meta name="robots" content="noindex">` directives are respected during HTML extraction.

---

## 5. Research Flow (Competitor Input -> Extracted Event)

1. `POST /api/competitors/:id/research` validates auth (`requireWriteAuth`), rate limit (`10/min`), and optional `topic`.
2. `buildCompetitorResearchQueries` generates up to `RESEARCH_MAX_QUERIES` focused queries from `competitor.name`, `competitor.website` (if present), `category`, `strategicFocus`, and `topic` across the 8 intelligence areas.
3. Configured search provider discovers candidate URLs; invalid/SSRF URLs are discarded immediately, and tracking parameters are stripped for URL deduplication.
4. Up to `RESEARCH_MAX_PAGES_FETCH` unique URLs are fetched via `safeFetchExternalUrl`. Accessible pages yield `accessStatus: 'fetched'` (`evidenceQuality: 'full_page'`); blocked/inaccessible/`noindex` pages retain `snippet_only` (or `inaccessible`) and never claim the full page was read.
5. Usable sources are wrapped in `<untrusted_web_signals>` and passed to `llmService.generateCompletion` with `enableTools: false`.
6. `validateExtractedResearchEvent` validates schema fields, ensures `sourceUrl` matches an actually discovered source, rejects invented dates, enforces server-side `evidenceQuality`/`extractionStatus`, and separates factual `description` from `strategicImplications`.
7. Existing events are fetched asynchronously via `await hindsightMemoryService.getAllEvents()`. Duplicate URLs or high-similarity titles are skipped; weaker `snippet_only` records are upgraded if `full_page` evidence is obtained, and stronger `full_page` records are never overwritten by weaker evidence.

---

## 6. API Changes & Example Response

**Endpoint:** `POST /api/competitors/:id/research` (protected by `requireWriteAuth` + `researchRateLimiter`)

- Returns `200` for `completed`, `partial`, `empty`, `unconfigured`, `llm_unconfigured`, `inaccessible`.
- Returns `429` for `rate_limited` and `502` for `provider_error` / `timeout` (preserving `data` telemetry).

Example `200` response (`completed` / `partial`):
```json
{
  "success": true,
  "message": "Discovered 2 source(s) (1 fetched): extracted 2 valid event(s), indexed 2 new event(s).",
  "data": {
    "searchedCompetitor": "NovaStack",
    "competitorId": "novastack",
    "status": "partial",
    "provider": "tavily",
    "queriesExecuted": ["\"NovaStack\" \"Data Infrastructure\" (product launch OR release OR update OR roadmap OR technology)"],
    "sourcesDiscovered": 2,
    "sourcesFetched": 1,
    "extractedCount": 2,
    "newEventsIndexed": 2,
    "skippedDuplicatesCount": 0,
    "rejectedInvalidCount": 1,
    "newEvents": [
      {
        "id": "evt-...",
        "competitorId": "novastack",
        "title": "NovaStack Finalized Azure Marketplace Co-Sell Partnership",
        "category": "Partnership",
        "description": "NovaStack finalized an Azure Marketplace co-sell partnership.",
        "eventDate": "2026-09-10",
        "publicationDate": "2026-09-10",
        "sourceUrl": "https://novastack.io/news/azure-cosell",
        "sourceTitle": "NovaStack Azure Co-Sell",
        "evidenceExcerpt": "NovaStack finalized an Azure Marketplace co-sell partnership on 2026-09-10.",
        "strategicImplications": "Strengthens enterprise cloud procurement channel.",
        "evidenceQuality": "full_page",
        "extractionStatus": "verified_source"
      }
    ],
    "partialErrors": [
      {
        "stage": "fetch",
        "url": "https://novastack.io/pricing?utm_medium=web",
        "status": "http_403",
        "error": "Source returned HTTP 403."
      }
    ]
  }
}
```

---

## 7. Test & Build Results

- **Server Automated Tests (`npm test --workspace=server`):** **42/42 tests passing** across **7 suites** (`0` failed, `0` skipped, duration `2026.37ms`):
  - `SSRF-Safe External Fetch Service` (`safeFetch.test.js`): 7 passed
  - `Phase 2: Research Provider, Content Extraction, AI Extraction & Deduplication` (`phase2_research.test.js`): 6 passed
  - `Live Research Service Asynchronous Handling & Resilience` (`liveResearch.test.js`): 4 passed
  - `Phase 1.1 Security Remediation Regression Suite` (`phase1_1_remediation.test.js`): 6 passed
  - `Phase 1 Final Security & Reliability Audit Tests` (`securityAudit.test.js`): 7 passed
  - `CompIntel AI API Integration & Security Tests` (`api.test.js`): 8 passed
  - `Validation & URL Safety` (`validation.test.js`): 4 passed
- **Frontend Production Build (`npm run build --workspace=client`):** **Passed** (`exit 0`, `1482` modules transformed, built in `8.47s`, bundle `dist/assets/index-C0526RB_.js`).

---

## 8. Known Limitations & Remaining Blockers

1. **Synthetic Dataset Competitors Have No Real Live Presence:** `competitorsData.js` tracks fictional companies (`NovaStack`, `CloudForge`, `DataPilot`) without `website` fields; real-world research testing requires either adding real target competitors (Phase 3 database/CRUD) or testing with real company names.
2. **Persistence Limitation:** Without `HINDSIGHT_API_KEY`, indexed events live in `localSessionStore` (ephemeral across server restarts). With Hindsight Cloud enabled, upgrading a `snippet_only` event to `full_page` appends a new retained node and relies on `deduplicateSemanticMemories` to select the canonical `full_page` node at query time because Hindsight Cloud is append-only.
3. **External API Keys Required for Live Execution:** Live discovery and AI extraction require valid `TAVILY_API_KEY` (or `BRAVE_SEARCH_API_KEY`) and `GROQ_API_KEY` in `server/.env`.
4. **Domain-Level `robots.txt` Fetching:** Currently checks HTML `<meta name="robots" content="noindex">` directives; full `robots.txt` parsing/caching per origin is not yet implemented.
