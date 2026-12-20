/**
 * CompIntel AI - Shared Groq Rate-Limit & Cooldown Coordinator
 *
 * Coordinates rate-limit cooldowns and header-based token headroom pacing across
 * all agents and concurrent API callers sharing the same Groq account/model quota.
 * Prevents immediate retry storms after HTTP 429 and enforces deadline budgets.
 */

function parsePositiveMs(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const str = String(raw).trim().toLowerCase();
  if (!str) return null;

  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const secs = Number(str);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
  }

  let totalMs = 0;
  let matched = false;
  const regex = /(\d+(?:\.\d+)?)\s*(ms|s|m|h)/g;
  let m;
  while ((m = regex.exec(str)) !== null) {
    matched = true;
    const val = Number(m[1]);
    if (!Number.isFinite(val)) continue;
    if (m[2] === 'ms') totalMs += val;
    else if (m[2] === 's') totalMs += val * 1000;
    else if (m[2] === 'm') totalMs += val * 60_000;
    else if (m[2] === 'h') totalMs += val * 3_600_000;
  }
  if (matched) return Math.round(totalMs);

  const parsedDate = Date.parse(String(raw));
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }
  return null;
}

function getHeaderValue(headers, name) {
  if (!headers) return null;
  const target = name.toLowerCase();
  if (typeof headers.get === 'function') {
    return headers.get(name) ?? headers.get(target) ?? null;
  }
  if (typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (String(k).toLowerCase() === target) return v;
    }
  }
  return null;
}

function sleepAbortable(ms, signal = null) {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    const err = new Error('Cooldown wait aborted.');
    err.name = 'AbortError';
    err.code = 'ABORT_ERR';
    return Promise.reject(err);
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('Cooldown wait aborted.');
      err.name = 'AbortError';
      err.code = 'ABORT_ERR';
      reject(err);
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function createGroqRateLimitCoordinator({
  defaultCooldownMs = 1_500,
  maxCooldownMs = 600_000,
  proactiveLowTokenThreshold = 1_200,
  targetHeadroomTokens = 2_400,
  maxProactiveCooldownMs = 25_000
} = {}) {
  const buckets = new Map();
  const dispatchTails = new Map();

  function getOrCreateBucket(key = 'groq:shared') {
    const normalizedKey = String(key || 'groq:shared');
    if (!buckets.has(normalizedKey)) {
      buckets.set(normalizedKey, {
        key: normalizedKey,
        cooldownUntil: 0,
        lastHitAt: null,
        lastHttpStatus: null,
        lastErrorCategory: null,
        lastRequestedDelayMs: null,
        lastReason: null,
        lastRemainingTokens: null,
        lastResetTokensMs: null,
        lastRemainingRequests: null,
        lastDispatchAt: 0,
        totalCooldownWaitMs: 0,
        cooldownWaitCount: 0
      });
    }
    return buckets.get(normalizedKey);
  }

  function snapshot(bucket, now = Date.now()) {
    return {
      key: bucket.key,
      cooldownUntil: bucket.cooldownUntil,
      remainingCooldownMs: Math.max(0, bucket.cooldownUntil - now),
      lastHitAt: bucket.lastHitAt,
      lastHttpStatus: bucket.lastHttpStatus,
      lastErrorCategory: bucket.lastErrorCategory,
      lastRequestedDelayMs: bucket.lastRequestedDelayMs,
      lastReason: bucket.lastReason,
      lastRemainingTokens: bucket.lastRemainingTokens,
      lastResetTokensMs: bucket.lastResetTokensMs,
      lastRemainingRequests: bucket.lastRemainingRequests,
      totalCooldownWaitMs: bucket.totalCooldownWaitMs,
      cooldownWaitCount: bucket.cooldownWaitCount
    };
  }

  return {
    resolveQuotaKey(model = null) {
      const m = typeof model === 'string' && model.trim() ? model.trim() : 'default';
      return `groq:${m}`;
    },

    getState(key = 'groq:shared', now = Date.now()) {
      return snapshot(getOrCreateBucket(key), now);
    },

    recordRateLimitHit({
      key = 'groq:shared',
      retryAfterMs = null,
      httpStatus = 429,
      errorCategory = 'rate_limit',
      reason = 'provider_429_rate_limit',
      now = Date.now()
    } = {}) {
      if (errorCategory === 'quota_exhausted' || errorCategory === 'auth_error') {
        return this.getState(key, now);
      }
      const bucket = getOrCreateBucket(key);
      const effectiveWait =
        typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0
          ? Math.min(Math.max(Math.round(retryAfterMs), 100), maxCooldownMs)
          : defaultCooldownMs;

      bucket.cooldownUntil = Math.max(bucket.cooldownUntil, now + effectiveWait);
      bucket.lastHitAt = now;
      bucket.lastHttpStatus = httpStatus ?? 429;
      bucket.lastErrorCategory = errorCategory || 'rate_limit';
      bucket.lastRequestedDelayMs = effectiveWait;
      bucket.lastReason = reason;
      return snapshot(bucket, now);
    },

    recordResponseHeaders({ key = 'groq:shared', headers = null, now = Date.now() } = {}) {
      const bucket = getOrCreateBucket(key);
      if (!headers) return snapshot(bucket, now);

      const remTokRaw = getHeaderValue(headers, 'x-ratelimit-remaining-tokens');
      const limitTokRaw = getHeaderValue(headers, 'x-ratelimit-limit-tokens');
      const resetTokRaw = getHeaderValue(headers, 'x-ratelimit-reset-tokens');
      const remReqRaw = getHeaderValue(headers, 'x-ratelimit-remaining-requests');

      const remTokens = remTokRaw !== null && String(remTokRaw).trim() !== '' ? Number(remTokRaw) : null;
      const limitTokens = limitTokRaw !== null && String(limitTokRaw).trim() !== '' ? Number(limitTokRaw) : null;
      const resetTokensMs = parsePositiveMs(resetTokRaw);
      const remRequests = remReqRaw !== null && String(remReqRaw).trim() !== '' ? Number(remReqRaw) : null;

      if (Number.isFinite(remTokens)) bucket.lastRemainingTokens = remTokens;
      if (Number.isFinite(resetTokensMs)) bucket.lastResetTokensMs = resetTokensMs;
      if (Number.isFinite(remRequests)) bucket.lastRemainingRequests = remRequests;

      if (
        (Number.isFinite(remTokens) && remTokens < proactiveLowTokenThreshold && resetTokensMs && resetTokensMs > 0) ||
        (Number.isFinite(remRequests) && remRequests <= 0 && resetTokensMs && resetTokensMs > 0)
      ) {
        let proactiveWait = Math.min(Math.round(resetTokensMs), maxProactiveCooldownMs);
        // Scale proactive wait proportionally to reach next-call headroom rather than waiting for 100% bucket refill
        if (
          Number.isFinite(remTokens) &&
          Number.isFinite(limitTokens) &&
          limitTokens > remTokens &&
          limitTokens > targetHeadroomTokens
        ) {
          const tokensNeeded = Math.max(0, targetHeadroomTokens - remTokens);
          const missingToFull = Math.max(1, limitTokens - remTokens);
          const scaled = Math.round(resetTokensMs * Math.min(1, tokensNeeded / missingToFull));
          proactiveWait = Math.min(Math.max(scaled, 250), maxProactiveCooldownMs);
        }
        bucket.cooldownUntil = Math.max(bucket.cooldownUntil, now + proactiveWait);
        bucket.lastRequestedDelayMs = proactiveWait;
        bucket.lastReason = 'proactive_token_headroom_low';
      }

      return snapshot(bucket, now);
    },

    async waitIfInCooldown({
      key = 'groq:shared',
      signal = null,
      maxWaitMs = null,
      minDispatchGapMs = 0,
      markDispatch = true
    } = {}) {
      if (signal?.aborted) {
        const err = new Error('Cooldown check aborted.');
        err.name = 'AbortError';
        err.code = 'ABORT_ERR';
        throw err;
      }

      const bucket = getOrCreateBucket(key);
      const initialNow = Date.now();
      const initialCooldownWait = Math.max(0, bucket.cooldownUntil - initialNow);
      const initialGapWait =
        minDispatchGapMs > 0 && bucket.lastDispatchAt > 0
          ? Math.max(0, bucket.lastDispatchAt + minDispatchGapMs - initialNow)
          : 0;
      const initialRequired = Math.max(initialCooldownWait, initialGapWait);

      // Fail fast without queueing behind another waiter if already exceeding caller's budget
      if (initialRequired > 0 && maxWaitMs !== null && initialRequired > maxWaitMs) {
        return {
          allowed: false,
          waitedMs: 0,
          requiredWaitMs: initialRequired,
          reason: initialCooldownWait > 0 ? 'cooldown_exceeds_remaining_budget' : 'pacing_exceeds_remaining_budget',
          state: snapshot(bucket, initialNow)
        };
      }

      const normalizedKey = bucket.key;
      const priorTail = dispatchTails.get(normalizedKey) || Promise.resolve();
      let releaseCurrent;
      const currentGate = new Promise((resolve) => {
        releaseCurrent = resolve;
      });
      const nextTail = priorTail.catch(() => {}).then(() => currentGate);
      dispatchTails.set(normalizedKey, nextTail);

      try {
        await priorTail.catch(() => {});

        if (signal?.aborted) {
          const err = new Error('Cooldown check aborted.');
          err.name = 'AbortError';
          err.code = 'ABORT_ERR';
          throw err;
        }

        const now = Date.now();
        const cooldownWaitMs = Math.max(0, bucket.cooldownUntil - now);
        const gapWaitMs =
          minDispatchGapMs > 0 && bucket.lastDispatchAt > 0
            ? Math.max(0, bucket.lastDispatchAt + minDispatchGapMs - now)
            : 0;
        const requiredWaitMs = Math.max(cooldownWaitMs, gapWaitMs);

        if (requiredWaitMs > 0 && maxWaitMs !== null && requiredWaitMs > maxWaitMs) {
          return {
            allowed: false,
            waitedMs: 0,
            requiredWaitMs,
            reason: cooldownWaitMs > 0 ? 'cooldown_exceeds_remaining_budget' : 'pacing_exceeds_remaining_budget',
            state: snapshot(bucket, now)
          };
        }

        let waitedMs = 0;
        if (requiredWaitMs > 0) {
          const waitStart = Date.now();
          await sleepAbortable(requiredWaitMs, signal);
          waitedMs = Date.now() - waitStart;
          bucket.totalCooldownWaitMs += waitedMs;
          bucket.cooldownWaitCount += 1;
        }

        if (markDispatch) {
          bucket.lastDispatchAt = Date.now();
        }
        return {
          allowed: true,
          waitedMs,
          requiredWaitMs,
          reason: cooldownWaitMs > 0 ? 'shared_cooldown_wait' : (gapWaitMs > 0 ? 'dispatch_pacing' : null),
          state: snapshot(bucket)
        };
      } finally {
        releaseCurrent();
        if (dispatchTails.get(normalizedKey) === nextTail) {
          dispatchTails.delete(normalizedKey);
        }
      }
    },

    reset(key = null) {
      if (key) {
        buckets.delete(String(key));
        dispatchTails.delete(String(key));
      } else {
        buckets.clear();
        dispatchTails.clear();
      }
    }
  };
}

export const sharedGroqRateLimitCoordinator = createGroqRateLimitCoordinator();

export function resetSharedGroqRateLimitCoordinator(key = null) {
  sharedGroqRateLimitCoordinator.reset(key);
}
