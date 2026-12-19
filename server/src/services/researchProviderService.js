/**
 * CompIntel AI - Research Search-Provider Abstraction
 *
 * Supports configured external search APIs (Tavily, Brave Search) using server-side
 * environment variables only. Never exposes API keys to the frontend and never
 * substitutes mock results when a provider is unconfigured or unavailable.
 */

import { safeFetchExternalUrl, validateExternalUrlSyntax } from './safeFetchService.js';
import { isValidIsoDate } from '../utils/validation.js';
import { logger } from '../utils/logger.js';

const PLACEHOLDER_PROVIDER_KEYS = new Set([
  '',
  'your_tavily_api_key_here',
  'your_brave_api_key_here',
  'PASTE_YOUR_KEY_HERE'
]);

function cleanEnvKey(value) {
  const trimmed = (value || '').trim();
  if (!trimmed || PLACEHOLDER_PROVIDER_KEYS.has(trimmed)) return '';
  return trimmed;
}

function parseBoundedInt(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function waitAbortable(ms, signal = null) {
  if (!signal) {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      if (typeof t.unref === 'function') t.unref();
    });
  }
  if (signal.aborted) {
    const abortErr = new Error('Search request aborted.');
    abortErr.code = 'ABORT_ERR';
    abortErr.name = 'AbortError';
    return Promise.reject(abortErr);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(t);
      const abortErr = new Error('Search request aborted.');
      abortErr.code = 'ABORT_ERR';
      abortErr.name = 'AbortError';
      reject(abortErr);
    };
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (typeof t.unref === 'function') t.unref();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Executes a search provider request with a single bounded transient retry on
 * 5xx/network/timeout failures (never retries 400/401/403/429 or aborts).
 */
async function executeWithSingleTransientRetry(fn, signal = null) {
  if (signal?.aborted) {
    const abortErr = new Error('Search request aborted.');
    abortErr.code = 'ABORT_ERR';
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  try {
    const first = await fn();
    if (signal?.aborted) return first;
    if (first && typeof first.statusCode === 'number' && first.statusCode >= 500 && first.statusCode < 600) {
      await waitAbortable(200, signal);
      if (signal?.aborted) return first;
      return await fn();
    }
    return first;
  } catch (err) {
    if (signal?.aborted || err?.code === 'ABORT_ERR' || err?.name === 'AbortError') throw err;
    const retryable = err?.code === 'NETWORK_ERROR' || err?.code === 'RESPONSE_READ_ERROR';
    if (!retryable) throw err;
    await waitAbortable(200, signal);
    if (signal?.aborted) throw err;
    return await fn();
  }
}

/**
 * Normalizes a candidate publication date string to YYYY-MM-DD when parseable.
 */
export function normalizePublishedDate(rawDate) {
  if (typeof rawDate !== 'string' || !rawDate.trim()) return null;
  const trimmed = rawDate.trim();
  if (isValidIsoDate(trimmed)) return trimmed;

  const isoPrefixMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoPrefixMatch && isValidIsoDate(isoPrefixMatch[1])) {
    return isoPrefixMatch[1];
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const iso = parsed.toISOString().split('T')[0];
    if (isValidIsoDate(iso)) return iso;
  }
  return null;
}

function normalizeSearchResultItem(raw, fallbackSourceName) {
  if (!raw || typeof raw !== 'object') return null;
  const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : '';
  const urlCheck = validateExternalUrlSyntax(rawUrl);
  if (!urlCheck.valid) return null;

  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 300) : '';
  const snippet = typeof raw.snippet === 'string' ? raw.snippet.trim().slice(0, 1500) : '';
  if (!title && !snippet) return null;

  return {
    title: title || urlCheck.hostname,
    url: urlCheck.url.toString(),
    snippet,
    publishedDate: normalizePublishedDate(raw.publishedDate),
    sourceName: raw.sourceName || fallbackSourceName || urlCheck.hostname
  };
}

/**
 * Tavily Search API Provider Adapter (https://api.tavily.com/search)
 */
export function createTavilyProvider({ fetchFn = safeFetchExternalUrl } = {}) {
  return {
    name: 'tavily',
    isConfigured: () => Boolean(cleanEnvKey(process.env.TAVILY_API_KEY)),
    async search({ query, maxResults = 5, timeoutMs = 8_000, signal = null }) {
      const apiKey = cleanEnvKey(process.env.TAVILY_API_KEY);
      if (!apiKey) {
        return {
          status: 'unconfigured',
          provider: 'tavily',
          results: [],
          error: 'TAVILY_API_KEY is not configured.'
        };
      }

      const boundedMax = parseBoundedInt(maxResults, 5, 1, 10);

      try {
        const res = await executeWithSingleTransientRetry(() =>
          fetchFn('https://api.tavily.com/search', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json'
            },
            body: JSON.stringify({
              api_key: apiKey,
              query,
              search_depth: 'basic',
              max_results: boundedMax,
              include_answer: false,
              include_raw_content: false
            }),
            totalTimeoutMs: timeoutMs,
            allowedContentTypes: ['application/json'],
            ...(signal ? { signal } : {})
          }),
          signal
        );

        if (res.statusCode === 429) {
          return {
            status: 'rate_limited',
            provider: 'tavily',
            results: [],
            error: 'Search provider rate limit exceeded.'
          };
        }

        if (res.statusCode < 200 || res.statusCode >= 300) {
          return {
            status: 'provider_error',
            provider: 'tavily',
            results: [],
            error: `Search provider returned HTTP ${res.statusCode}.`
          };
        }

        const parsed = JSON.parse(res.body || '{}');
        const rawList = Array.isArray(parsed.results) ? parsed.results : [];
        const normalized = rawList
          .map((item) =>
            normalizeSearchResultItem(
              {
                title: item.title,
                url: item.url,
                snippet: item.content || item.snippet || '',
                publishedDate: item.published_date || item.publishedDate || null
              },
              'Tavily Search'
            )
          )
          .filter(Boolean)
          .slice(0, boundedMax);

        return {
          status: normalized.length > 0 ? 'ok' : 'empty',
          provider: 'tavily',
          results: normalized
        };
      } catch (err) {
        const isTimeout = err?.code === 'REQUEST_TIMEOUT' || err?.code === 'CONNECT_TIMEOUT';
        logger.warn('Tavily provider search failed:', { code: err?.code, message: err?.message });
        return {
          status: isTimeout ? 'timeout' : 'provider_error',
          provider: 'tavily',
          results: [],
          error: isTimeout ? 'Search provider request timed out.' : 'Search provider request failed.'
        };
      }
    }
  };
}

/**
 * Brave Web Search API Provider Adapter (https://api.search.brave.com/res/v1/web/search)
 */
export function createBraveProvider({ fetchFn = safeFetchExternalUrl } = {}) {
  return {
    name: 'brave',
    isConfigured: () => Boolean(cleanEnvKey(process.env.BRAVE_SEARCH_API_KEY)),
    async search({ query, maxResults = 5, timeoutMs = 8_000, signal = null }) {
      const apiKey = cleanEnvKey(process.env.BRAVE_SEARCH_API_KEY);
      if (!apiKey) {
        return {
          status: 'unconfigured',
          provider: 'brave',
          results: [],
          error: 'BRAVE_SEARCH_API_KEY is not configured.'
        };
      }

      const boundedMax = parseBoundedInt(maxResults, 5, 1, 10);
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${boundedMax}`;

      try {
        const res = await executeWithSingleTransientRetry(() =>
          fetchFn(url, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'X-Subscription-Token': apiKey
            },
            totalTimeoutMs: timeoutMs,
            allowedContentTypes: ['application/json'],
            ...(signal ? { signal } : {})
          }),
          signal
        );

        if (res.statusCode === 429) {
          return {
            status: 'rate_limited',
            provider: 'brave',
            results: [],
            error: 'Search provider rate limit exceeded.'
          };
        }

        if (res.statusCode < 200 || res.statusCode >= 300) {
          return {
            status: 'provider_error',
            provider: 'brave',
            results: [],
            error: `Search provider returned HTTP ${res.statusCode}.`
          };
        }

        const parsed = JSON.parse(res.body || '{}');
        const rawList = Array.isArray(parsed?.web?.results) ? parsed.web.results : [];
        const normalized = rawList
          .map((item) =>
            normalizeSearchResultItem(
              {
                title: item.title,
                url: item.url,
                snippet: item.description || '',
                publishedDate: item.page_age || item.age || null
              },
              'Brave Search'
            )
          )
          .filter(Boolean)
          .slice(0, boundedMax);

        return {
          status: normalized.length > 0 ? 'ok' : 'empty',
          provider: 'brave',
          results: normalized
        };
      } catch (err) {
        const isTimeout = err?.code === 'REQUEST_TIMEOUT' || err?.code === 'CONNECT_TIMEOUT';
        logger.warn('Brave provider search failed:', { code: err?.code, message: err?.message });
        return {
          status: isTimeout ? 'timeout' : 'provider_error',
          provider: 'brave',
          results: [],
          error: isTimeout ? 'Search provider request timed out.' : 'Search provider request failed.'
        };
      }
    }
  };
}

/**
 * Resolves the active server-configured search provider (never falls back to mock data).
 */
export function resolveResearchProvider({ fetchFn = safeFetchExternalUrl } = {}) {
  const configuredName = (process.env.RESEARCH_PROVIDER || '').trim().toLowerCase();
  const tavily = createTavilyProvider({ fetchFn });
  const brave = createBraveProvider({ fetchFn });

  if (configuredName === 'tavily') {
    return tavily.isConfigured() ? tavily : null;
  }
  if (configuredName === 'brave') {
    return brave.isConfigured() ? brave : null;
  }

  // Auto-select first configured provider when RESEARCH_PROVIDER is not explicitly pinned
  if (tavily.isConfigured()) return tavily;
  if (brave.isConfigured()) return brave;

  return null;
}

export function getResearchProviderStatus() {
  const provider = resolveResearchProvider();
  return {
    configured: Boolean(provider),
    provider: provider ? provider.name : null,
    maxResultsPerQuery: parseBoundedInt(process.env.RESEARCH_MAX_RESULTS_PER_QUERY, 5, 1, 10),
    timeoutMs: parseBoundedInt(process.env.RESEARCH_TIMEOUT_MS, 8000, 1000, 20000)
  };
}
