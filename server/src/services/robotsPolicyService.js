/**
 * CompIntel AI - Centralized robots.txt Policy & Compliance Service (Phase 2.1)
 *
 * Enforces RFC 9309-aligned robots.txt retrieval and evaluation:
 * - Always fetches `<origin>/robots.txt` through `safeFetchExternalUrl` (never bypasses SSRF checks)
 * - Caches parsed rules per origin with configurable TTL (`ROBOTS_CACHE_TTL_MS`)
 * - Deduplicates concurrent in-flight requests per origin
 * - Isolates rules strictly by origin (never applies one website's rules to another)
 * - Matches specific `CompIntel-AI-Research` user-agent groups before falling back to `*`
 * - Supports `Allow` and `Disallow` rules with `*` wildcards and `$` end-anchors (longest match wins)
 * - Handles unavailable (`5xx`, `401`, `403`, `429`), unreachable (DNS/timeout/network/SSRF),
 *   and malformed (`<html` / binary / invalid) responses conservatively (disallows crawling)
 */

import { safeFetchExternalUrl, validateExternalUrlSyntax } from './safeFetchService.js';
import { logger } from '../utils/logger.js';

export const USER_AGENT_TOKEN = 'compintel-ai-research';
export const DEFAULT_ROBOTS_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_ROBOTS_TIMEOUT_MS = 5_000;

function parseBoundedInt(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/**
 * Compiles a robots.txt path pattern (supporting `*` wildcards and `$` end anchor)
 * into a RegExp.
 */
function compileRobotsPattern(pattern) {
  let regexStr = '^';
  let hasEndAnchor = false;
  let working = pattern;

  if (working.endsWith('$')) {
    hasEndAnchor = true;
    working = working.slice(0, -1);
  }

  for (let i = 0; i < working.length; i += 1) {
    const ch = working[i];
    if (ch === '*') {
      regexStr += '.*';
    } else {
      regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }

  if (hasEndAnchor) {
    regexStr += '$';
  }

  return {
    regex: new RegExp(regexStr),
    length: pattern.length
  };
}

/**
 * Checks whether a fetched 200 robots.txt payload appears malformed (HTML document, binary control chars,
 * or non-directive prose with no valid robots directives).
 */
export function isMalformedRobotsTxt(rawText) {
  if (typeof rawText !== 'string') return true;
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(rawText)) return true;

  const trimmedStart = rawText.trim().slice(0, 500).toLowerCase();
  if (trimmedStart.startsWith('<!doctype') || trimmedStart.startsWith('<html') || trimmedStart.includes('<head>') || trimmedStart.includes('<body')) {
    return true;
  }

  const nonEmptyLines = rawText
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);

  if (nonEmptyLines.length === 0) {
    // Empty robots.txt is valid per RFC 9309 (allows all)
    return false;
  }

  let validDirectiveCount = 0;
  let invalidLineCount = 0;

  for (const line of nonEmptyLines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      invalidLineCount += 1;
      continue;
    }
    const field = line.slice(0, colonIdx).trim().toLowerCase();
    if (['user-agent', 'allow', 'disallow', 'sitemap', 'crawl-delay', 'host'].includes(field)) {
      validDirectiveCount += 1;
    } else {
      // Unknown directives are tolerated per RFC 9309 if valid colon format exists
      validDirectiveCount += 1;
    }
  }

  if (validDirectiveCount === 0 && invalidLineCount > 0) {
    return true;
  }

  return false;
}

/**
 * Parses a robots.txt document into user-agent groups containing Allow/Disallow rules.
 */
export function parseRobotsTxt(rawText) {
  const groups = [];
  let currentGroup = null;
  let sawRuleInCurrentGroup = false;

  const lines = String(rawText || '').split(/\r?\n/);

  for (const rawLine of lines) {
    const cleanLine = rawLine.replace(/#.*$/, '').trim();
    if (!cleanLine) continue;

    const colonIdx = cleanLine.indexOf(':');
    if (colonIdx <= 0) continue;

    const field = cleanLine.slice(0, colonIdx).trim().toLowerCase();
    const value = cleanLine.slice(colonIdx + 1).trim();

    if (field === 'user-agent') {
      if (!currentGroup || sawRuleInCurrentGroup) {
        currentGroup = {
          userAgents: [],
          rules: []
        };
        groups.push(currentGroup);
        sawRuleInCurrentGroup = false;
      }
      if (value) {
        currentGroup.userAgents.push(value.toLowerCase());
      }
      continue;
    }

    if ((field === 'allow' || field === 'disallow') && currentGroup) {
      sawRuleInCurrentGroup = true;
      // Empty `Disallow:` means allow everything (no disallow rule added)
      if (field === 'disallow' && value === '') {
        continue;
      }
      if (value) {
        const compiled = compileRobotsPattern(value);
        currentGroup.rules.push({
          type: field,
          pattern: value,
          regex: compiled.regex,
          length: compiled.length
        });
      }
    }
  }

  return groups;
}

/**
 * Selects and combines matching rules per RFC 9309 Section 2.2.1:
 * - User-agent tokens match when `agentToken` starts with or contains the product token
 *   (specifically `tokenLower === ua` or `tokenLower.startsWith(ua + '-')` / `tokenLower.startsWith(ua)`),
 *   NOT when a longer unrelated `ua` happens to start with our token.
 * - All groups matching the longest matching specific product token are combined (even if separated by other groups).
 * - Even an empty matching specific group overrides `*`.
 * - Falls back to combining all `User-agent: *` groups only when no specific group matched.
 */
export function selectMatchingRules(groups, agentToken = USER_AGENT_TOKEN) {
  const tokenLower = agentToken.toLowerCase();
  const specificRules = [];
  const wildcardRules = [];
  let bestSpecificLen = 0;
  let matchedSpecificGroup = false;

  for (const group of groups) {
    let groupMatchedWildcard = false;
    let groupBestSpecificLen = 0;

    for (const ua of group.userAgents) {
      if (ua === '*') {
        groupMatchedWildcard = true;
      } else if (tokenLower === ua || tokenLower.startsWith(ua) || tokenLower.includes(ua)) {
        if (ua.length > groupBestSpecificLen) {
          groupBestSpecificLen = ua.length;
        }
      }
    }

    if (groupBestSpecificLen > 0) {
      matchedSpecificGroup = true;
      if (groupBestSpecificLen > bestSpecificLen) {
        bestSpecificLen = groupBestSpecificLen;
        specificRules.length = 0;
        specificRules.push(...group.rules);
      } else if (groupBestSpecificLen === bestSpecificLen) {
        specificRules.push(...group.rules);
      }
    }

    if (groupMatchedWildcard) {
      wildcardRules.push(...group.rules);
    }
  }

  return matchedSpecificGroup ? specificRules : wildcardRules;
}

/**
 * Evaluates parsed robots groups against a specific URL path+search.
 */
export function evaluateRobotsRules(groups, pathWithQuery, agentToken = USER_AGENT_TOKEN) {
  const rules = selectMatchingRules(groups, agentToken);
  if (rules.length === 0) {
    return { allowed: true, matchedRule: null };
  }

  const target = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  let bestMatch = null;

  for (const rule of rules) {
    if (rule.regex.test(target)) {
      if (!bestMatch || rule.length > bestMatch.length) {
        bestMatch = rule;
      } else if (rule.length === bestMatch.length && rule.type === 'allow' && bestMatch.type === 'disallow') {
        // RFC 9309: Allow wins on equal-length tie
        bestMatch = rule;
      }
    }
  }

  if (!bestMatch) {
    return { allowed: true, matchedRule: null };
  }

  return {
    allowed: bestMatch.type === 'allow',
    matchedRule: `${bestMatch.type}: ${bestMatch.pattern}`
  };
}

/**
 * Factory creating an isolated robots.txt compliance policy service with origin-scoped caching.
 */
export function createRobotsPolicyService({
  fetchFn = safeFetchExternalUrl,
  cacheTtlMs = null,
  timeoutMs = null,
  nowFn = () => Date.now()
} = {}) {
  const cache = new Map();
  const inFlight = new Map();

  function getTtlMs() {
    if (typeof cacheTtlMs === 'number' && Number.isFinite(cacheTtlMs) && cacheTtlMs >= 0) {
      return cacheTtlMs;
    }
    return parseBoundedInt(process.env.ROBOTS_CACHE_TTL_MS, DEFAULT_ROBOTS_CACHE_TTL_MS, 1_000, 86_400_000);
  }

  function getTimeoutMs() {
    if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      return timeoutMs;
    }
    return parseBoundedInt(process.env.ROBOTS_TIMEOUT_MS, DEFAULT_ROBOTS_TIMEOUT_MS, 500, 15_000);
  }

  async function fetchOriginPolicy(origin, signal = null) {
    const robotsUrl = `${origin}/robots.txt`;
    const ttl = getTtlMs();
    const reqTimeout = getTimeoutMs();

    try {
      const res = await fetchFn(robotsUrl, {
        method: 'GET',
        totalTimeoutMs: reqTimeout,
        allowedContentTypes: ['text/plain'],
        ...(signal ? { signal } : {})
      });

      const status = res.statusCode;

      if (status >= 200 && status < 300) {
        if (isMalformedRobotsTxt(res.body)) {
          logger.warn(`[RobotsPolicy] Malformed robots.txt received for ${origin}; failing closed.`);
          return {
            origin,
            policyStatus: 'malformed',
            defaultAllow: false,
            groups: [],
            reason: 'robots.txt content was malformed; crawling disallowed conservatively.',
            expiresAt: nowFn() + ttl
          };
        }

        const groups = parseRobotsTxt(res.body || '');
        return {
          origin,
          policyStatus: 'loaded',
          defaultAllow: true,
          groups,
          reason: null,
          expiresAt: nowFn() + ttl
        };
      }

      if (status === 404 || status === 410) {
        // RFC 9309: 404/410 indicates no robots.txt rules exist on this origin
        return {
          origin,
          policyStatus: 'not_found',
          defaultAllow: true,
          groups: [],
          reason: null,
          expiresAt: nowFn() + ttl
        };
      }

      // 401, 403, 429, 5xx, or unexpected status -> fail closed conservatively
      logger.warn(`[RobotsPolicy] robots.txt unavailable for ${origin} (HTTP ${status}); failing closed.`);
      return {
        origin,
        policyStatus: 'unavailable',
        defaultAllow: false,
        groups: [],
        reason: `robots.txt returned HTTP ${status}; crawling disallowed conservatively.`,
        expiresAt: nowFn() + Math.min(ttl, 5 * 60 * 1000)
      };
    } catch (err) {
      // Never poison the origin cache with caller cancellation/timeout aborts
      if (signal?.aborted || err?.code === 'ABORT_ERR' || err?.name === 'AbortError') {
        throw err;
      }
      // Network failure, timeout, SSRF redirect block, unsupported content type -> fail closed
      logger.warn(`[RobotsPolicy] Failed to retrieve robots.txt for ${origin}:`, {
        code: err?.code,
        message: err?.message
      });
      return {
        origin,
        policyStatus: 'unreachable',
        defaultAllow: false,
        groups: [],
        reason: err?.code === 'UNSUPPORTED_CONTENT_TYPE'
          ? 'robots.txt returned unsupported content type; crawling disallowed conservatively.'
          : 'robots.txt unreachable or blocked by SSRF policy; crawling disallowed conservatively.',
        expiresAt: nowFn() + Math.min(ttl, 5 * 60 * 1000)
      };
    }
  }

  async function getPolicyForOrigin(origin, signal = null) {
    const cached = cache.get(origin);
    if (cached && cached.expiresAt > nowFn()) {
      return { ...cached, cacheHit: true };
    }

    if (inFlight.has(origin)) {
      const policy = await inFlight.get(origin);
      return { ...policy, cacheHit: true };
    }

    const promise = fetchOriginPolicy(origin, signal)
      .then((policy) => {
        cache.set(origin, policy);
        return policy;
      })
      .finally(() => {
        inFlight.delete(origin);
      });

    inFlight.set(origin, promise);
    const policy = await promise;
    return { ...policy, cacheHit: false };
  }

  return {
    /**
     * Checks whether `targetUrl` may be fetched under its origin's robots.txt policy.
     */
    async canFetch(targetUrl, { signal = null } = {}) {
      const syntax = validateExternalUrlSyntax(targetUrl);
      if (!syntax.valid) {
        return {
          allowed: false,
          origin: null,
          policyStatus: 'invalid_url',
          matchedRule: null,
          cacheHit: false,
          reason: syntax.error
        };
      }

      const origin = syntax.url.origin;
      const policy = await getPolicyForOrigin(origin, signal);

      if (!policy.defaultAllow) {
        return {
          allowed: false,
          origin,
          policyStatus: policy.policyStatus,
          matchedRule: null,
          cacheHit: policy.cacheHit,
          reason: policy.reason || 'robots.txt unavailable; crawling disallowed conservatively.'
        };
      }

      const pathWithQuery = `${syntax.url.pathname}${syntax.url.search}`;
      const evalResult = evaluateRobotsRules(policy.groups, pathWithQuery, USER_AGENT_TOKEN);

      return {
        allowed: evalResult.allowed,
        origin,
        policyStatus: policy.policyStatus,
        matchedRule: evalResult.matchedRule,
        cacheHit: policy.cacheHit,
        reason: evalResult.allowed
          ? null
          : `Disallowed by robots.txt (${evalResult.matchedRule})`
      };
    },

    clearCache() {
      cache.clear();
      inFlight.clear();
    },

    getCacheSize() {
      return cache.size;
    }
  };
}

export const robotsPolicyService = createRobotsPolicyService();
