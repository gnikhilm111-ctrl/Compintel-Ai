/**
 * CompIntel AI - Multi-Agent Execution Utilities
 *
 * Provides AbortController-backed bounded timeouts, cancellation propagation,
 * retry limits (never retrying after timeout/abort), safe JSON parsing, and
 * untrusted-data LLM invocation.
 *
 * Note on non-cancellable operations:
 * - Already-dispatched PostgreSQL Prisma queries or custom injected callbacks that
 *   ignore the supplied `signal` cannot be forcibly pre-empted at socket level,
 *   though downstream loops and HTTP requests check `signal.aborted` and abort immediately.
 */

import { llmService, isGroqConfigured, getConfiguredGroqModel } from '../services/llmService.js';
import { sharedGroqRateLimitCoordinator } from '../services/groqRateLimitCoordinator.js';

export class AgentTimeoutError extends Error {
  constructor(agentName, timeoutMs) {
    super(`${agentName} timed out after ${timeoutMs}ms.`);
    this.name = 'AgentTimeoutError';
    this.code = 'AGENT_TIMEOUT';
  }
}

export class AgentProviderError extends Error {
  constructor(message, diagnostics = {}) {
    super(message);
    this.name = 'AgentProviderError';
    this.code = 'AGENT_PROVIDER_ERROR';
    this.httpStatus = diagnostics.httpStatus ?? null;
    this.errorCategory = diagnostics.errorCategory || 'upstream_error';
    this.retryable = typeof diagnostics.retryable === 'boolean' ? diagnostics.retryable : false;
    this.nonRetryable = !this.retryable;
    this.retryAfterMs = diagnostics.retryAfterMs ?? null;
    this.diagnostics = diagnostics;
  }
}

function sanitizeTokenUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const out = {};
  if (typeof usage.prompt_tokens === 'number') out.promptTokens = usage.prompt_tokens;
  if (typeof usage.completion_tokens === 'number') out.completionTokens = usage.completion_tokens;
  if (typeof usage.total_tokens === 'number') out.totalTokens = usage.total_tokens;
  if (typeof usage.completion_tokens_details?.reasoning_tokens === 'number') {
    out.reasoningTokens = usage.completion_tokens_details.reasoning_tokens;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function waitAbortable(ms, signal = null) {
  if (!signal) {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      if (typeof t.unref === 'function') t.unref();
    });
  }
  if (signal.aborted) {
    const abortErr = new Error('Agent retry wait aborted.');
    abortErr.name = 'AbortError';
    abortErr.code = 'ABORT_ERR';
    return Promise.reject(abortErr);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(t);
      const abortErr = new Error('Agent retry wait aborted.');
      abortErr.name = 'AbortError';
      abortErr.code = 'ABORT_ERR';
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

function computeRetryDelayMs(err, attempt) {
  const category = err?.errorCategory || err?.diagnostics?.errorCategory || '';
  const status = err?.httpStatus ?? err?.diagnostics?.httpStatus ?? null;
  const explicitRetryAfter = err?.retryAfterMs ?? err?.diagnostics?.retryAfterMs ?? null;

  if (status === 429 || category === 'rate_limit') {
    if (typeof explicitRetryAfter === 'number' && Number.isFinite(explicitRetryAfter) && explicitRetryAfter > 0) {
      // Respect the provider's actual Retry-After/reset duration; never sleep less and retry prematurely.
      return Math.max(Math.round(explicitRetryAfter), 100);
    }
    return Math.min(1_500 * (2 ** Math.max(0, attempt - 1)), 10_000);
  }

  if (category === 'provider_server_error' || category === 'network_error' || (status && status >= 500)) {
    return Math.min(400 * (2 ** Math.max(0, attempt - 1)), 4_000);
  }

  if (category === 'malformed_json' || category === 'provider_fallback') {
    return 250;
  }

  return 300;
}

export async function runWithTimeout(promiseFactory, timeoutMs, agentName = 'Agent', parentSignal = null) {
  const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : 15_000;

  if (parentSignal?.aborted) {
    const abortErr = new Error(`${agentName} cancelled before start.`);
    abortErr.name = 'AbortError';
    abortErr.code = 'ABORT_ERR';
    throw abortErr;
  }

  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  if (parentSignal) {
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => promiseFactory({ signal: controller.signal })),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new AgentTimeoutError(agentName, effectiveTimeout);
          controller.abort(timeoutErr);
          reject(timeoutErr);
        }, effectiveTimeout);
        if (typeof timer.unref === 'function') timer.unref();
      })
    ]);
  } finally {
    clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

export async function executeAgentTaskWithRetry({
  agentName,
  taskFn,
  timeoutMs = 15_000,
  maxRetries = 1,
  signal = null,
  rateLimitCoordinator = null,
  quotaKey = null
}) {
  const startAll = Date.now();
  const overallBudgetMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : 15_000;
  const deadlineAt = startAll + overallBudgetMs;
  const minRetryExecutionBufferMs = Math.max(500, Math.min(2_000, Math.round(overallBudgetMs * 0.1)));
  const maxAttempts = Math.max(1, Math.min(5, 1 + Number(maxRetries || 0)));
  const effectiveQuotaKey = quotaKey || rateLimitCoordinator?.resolveQuotaKey(getConfiguredGroqModel()) || 'groq:shared';
  let attempt = 0;
  let lastError = null;
  let timedOut = false;
  let lastDiagnostics = null;
  let preAttemptCooldownWaitMs = 0;
  let llmInternalWaitMs = 0;
  const attemptHistory = [];

  while (attempt < maxAttempts) {
    if (signal?.aborted) {
      lastError = lastError || new Error(`${agentName} cancelled.`);
      break;
    }

    const remainingBeforeAttempt = deadlineAt - Date.now();
    if (attempt > 0 && remainingBeforeAttempt < 300) {
      break;
    }

    if (rateLimitCoordinator) {
      const maxCooldownWaitMs = Math.max(0, remainingBeforeAttempt - minRetryExecutionBufferMs);
      let preGate;
      try {
        preGate = await rateLimitCoordinator.waitIfInCooldown({
          key: effectiveQuotaKey,
          signal,
          maxWaitMs: maxCooldownWaitMs,
          markDispatch: false
        });
      } catch (waitErr) {
        lastError = waitErr;
        if (signal?.aborted) {
          timedOut = timedOut || signal?.reason?.code === 'AGENT_TIMEOUT';
        }
        break;
      }

      preAttemptCooldownWaitMs += preGate.waitedMs || 0;
      if (!preGate.allowed) {
        const skippedDiag = {
          provider: 'Groq SDK',
          model: getConfiguredGroqModel(),
          httpStatus: 429,
          errorCategory: 'rate_limit',
          retryable: true,
          cooldownSkipped: true,
          attemptNumber: Math.max(1, attempt),
          retryCount: Math.max(0, attempt - 1),
          requestDuration: 0,
          requestedRetryDelayMs: preGate.requiredWaitMs,
          actualRetryDelayMs: attemptHistory.reduce((sum, a) => sum + (a.actualRetryDelayMs || 0), 0),
          waitDurationMs: attemptHistory.reduce((sum, a) => sum + (a.actualRetryDelayMs || 0), 0) + preAttemptCooldownWaitMs + llmInternalWaitMs,
          cooldownWaitedMs: preAttemptCooldownWaitMs,
          retryDelayMs: null,
          retryStoppedReason: preGate.reason || 'cooldown_exceeds_remaining_budget',
          finishReason: null,
          tokenUsage: null,
          attemptHistory: [
            ...attemptHistory,
            {
              attemptNumber: attempt + 1,
              skippedBeforeDispatch: true,
              httpStatus: 429,
              errorCategory: 'rate_limit',
              retryable: true,
              requestDuration: 0,
              requestedRetryDelayMs: preGate.requiredWaitMs,
              actualRetryDelayMs: 0,
              retryDelayMs: null,
              retryStoppedReason: preGate.reason || 'cooldown_exceeds_remaining_budget'
            }
          ]
        };
        lastDiagnostics = skippedDiag;
        lastError = new AgentProviderError(
          `Shared Groq rate-limit cooldown (${preGate.requiredWaitMs}ms) exceeds remaining ${agentName} budget.`,
          skippedDiag
        );
        break;
      }
    }

    attempt += 1;
    const attemptStartedAt = Date.now();
    try {
      const value = await runWithTimeout(
        ({ signal: attemptSignal }) => taskFn({ attempt, signal: attemptSignal, remainingMs: Math.max(250, deadlineAt - Date.now()) }),
        Math.max(50, deadlineAt - Date.now()),
        agentName,
        signal
      );
      const attemptDuration = Date.now() - attemptStartedAt;
      if (typeof value?.diagnostics?.waitDurationMs === 'number' && value.diagnostics.waitDurationMs > 0) {
        llmInternalWaitMs += value.diagnostics.waitDurationMs;
      }
      const priorRequestedDelay = [...attemptHistory].reverse().find((a) => a.requestedRetryDelayMs != null)?.requestedRetryDelayMs ?? null;
      const priorErrorAttempt = [...attemptHistory].reverse().find((a) => a.errorCategory != null) || null;
      const totalActualDelay = attemptHistory.reduce((sum, a) => sum + (a.actualRetryDelayMs || 0), 0);
      const totalWaitDurationMs = totalActualDelay + preAttemptCooldownWaitMs + llmInternalWaitMs;
      const successDiag = value?.diagnostics
        ? {
            ...value.diagnostics,
            attemptNumber: attempt,
            retryCount: Math.max(0, attempt - 1),
            retried: attempt > 1,
            recoveredAfterRetry: attempt > 1,
            lastErrorHttpStatus: priorErrorAttempt?.httpStatus ?? null,
            lastErrorCategory: priorErrorAttempt?.errorCategory ?? null,
            requestDuration: value.diagnostics.requestDuration ?? attemptDuration,
            requestedRetryDelayMs: priorRequestedDelay,
            actualRetryDelayMs: totalActualDelay,
            waitDurationMs: totalWaitDurationMs,
            cooldownWaitedMs: preAttemptCooldownWaitMs + llmInternalWaitMs,
            retryDelayMs: attemptHistory.length > 0 ? attemptHistory[attemptHistory.length - 1].retryDelayMs : null,
            retryStoppedReason: null,
            attemptHistory: [
              ...attemptHistory,
              {
                attemptNumber: attempt,
                httpStatus: value.diagnostics.httpStatus ?? 200,
                errorCategory: null,
                retryable: null,
                requestDuration: value.diagnostics.requestDuration ?? attemptDuration,
                requestedRetryDelayMs: null,
                actualRetryDelayMs: 0,
                retryDelayMs: null,
                retryStoppedReason: null
              }
            ]
          }
        : null;

      return {
        ok: true,
        value,
        attemptCount: attempt,
        durationMs: Date.now() - startAll,
        timedOut: false,
        error: null,
        diagnostics: successDiag
      };
    } catch (err) {
      const attemptDuration = Date.now() - attemptStartedAt;
      lastError = err;
      const isAbortOrTimeout =
        err instanceof AgentTimeoutError ||
        err?.code === 'AGENT_TIMEOUT' ||
        err?.name === 'AbortError' ||
        err?.code === 'ABORT_ERR' ||
        Boolean(signal?.aborted);

      if (err instanceof AgentTimeoutError || err?.code === 'AGENT_TIMEOUT') {
        timedOut = true;
      }

      const baseDiag = err?.diagnostics || {
        provider: err?.diagnostics?.provider || null,
        model: err?.diagnostics?.model || null,
        httpStatus: err?.httpStatus ?? null,
        errorCategory: isAbortOrTimeout ? 'timeout_or_abort' : (err?.errorCategory || 'agent_error'),
        retryable: !isAbortOrTimeout && err?.nonRetryable !== true,
        retryAfterMs: err?.retryAfterMs ?? null,
        finishReason: null,
        tokenUsage: null
      };

      if (typeof baseDiag.waitDurationMs === 'number' && baseDiag.waitDurationMs > 0) {
        llmInternalWaitMs += baseDiag.waitDurationMs;
      }

      const requestedRetryDelayMs =
        typeof baseDiag.retryAfterMs === 'number' && Number.isFinite(baseDiag.retryAfterMs) && baseDiag.retryAfterMs > 0
          ? Math.round(baseDiag.retryAfterMs)
          : null;

      if (
        rateLimitCoordinator &&
        !baseDiag.cooldownSkipped &&
        (baseDiag.httpStatus === 429 || baseDiag.errorCategory === 'rate_limit') &&
        baseDiag.errorCategory !== 'quota_exhausted'
      ) {
        rateLimitCoordinator.recordRateLimitHit({
          key: effectiveQuotaKey,
          retryAfterMs: requestedRetryDelayMs,
          httpStatus: baseDiag.httpStatus ?? 429,
          errorCategory: 'rate_limit',
          reason: 'agent_429_rate_limit'
        });
      }

      let scheduledRetryDelayMs = null;
      let stopReason = null;
      const willConsiderRetry =
        attempt < maxAttempts &&
        !isAbortOrTimeout &&
        !baseDiag.cooldownSkipped &&
        err?.nonRetryable !== true &&
        baseDiag.retryable !== false;

      if (willConsiderRetry) {
        const requiredDelay = computeRetryDelayMs(err, attempt);
        const remainingAfterWait = deadlineAt - Date.now() - requiredDelay;
        if (remainingAfterWait >= minRetryExecutionBufferMs) {
          scheduledRetryDelayMs = requiredDelay;
        } else {
          stopReason = requestedRetryDelayMs != null
            ? 'retry_after_exceeds_remaining_budget'
            : 'insufficient_remaining_budget';
        }
      } else if (baseDiag.cooldownSkipped) {
        stopReason = baseDiag.retryStoppedReason || 'cooldown_exceeds_remaining_budget';
      } else if (isAbortOrTimeout) {
        stopReason = 'timeout_or_abort';
      } else if (err?.nonRetryable === true || baseDiag.retryable === false) {
        stopReason = baseDiag.errorCategory === 'quota_exhausted'
          ? 'quota_exhausted'
          : 'non_retryable_error';
      } else {
        stopReason = 'max_retries_exhausted';
      }

      const entry = {
        provider: baseDiag.provider || null,
        model: baseDiag.model || null,
        httpStatus: baseDiag.httpStatus ?? null,
        errorCategory: baseDiag.errorCategory || 'agent_error',
        retryable: Boolean(baseDiag.retryable && !isAbortOrTimeout && err?.nonRetryable !== true),
        attemptNumber: attempt,
        requestDuration: baseDiag.requestDuration ?? baseDiag.requestDurationMs ?? attemptDuration,
        requestedRetryDelayMs,
        actualRetryDelayMs: 0,
        retryDelayMs: scheduledRetryDelayMs,
        retryStoppedReason: stopReason,
        finishReason: baseDiag.finishReason ?? null,
        tokenUsage: baseDiag.tokenUsage ?? null
      };
      attemptHistory.push(entry);

      const priorScheduledDelay = attemptHistory.length > 1 ? attemptHistory[attemptHistory.length - 2].retryDelayMs : null;
      const priorRequestedDelay = [...attemptHistory].reverse().find((a) => a.requestedRetryDelayMs != null)?.requestedRetryDelayMs ?? null;
      const totalActualDelaySoFar = attemptHistory.reduce((sum, a) => sum + (a.actualRetryDelayMs || 0), 0);

      lastDiagnostics = {
        ...entry,
        retryCount: Math.max(0, attempt - 1),
        retried: attempt > 1,
        recoveredAfterRetry: false,
        requestedRetryDelayMs: requestedRetryDelayMs ?? priorRequestedDelay,
        actualRetryDelayMs: totalActualDelaySoFar,
        waitDurationMs: totalActualDelaySoFar + preAttemptCooldownWaitMs + llmInternalWaitMs,
        cooldownWaitedMs: preAttemptCooldownWaitMs + llmInternalWaitMs,
        retryDelayMs: scheduledRetryDelayMs ?? priorScheduledDelay,
        retryStoppedReason: stopReason,
        attemptHistory: [...attemptHistory]
      };

      // Never launch duplicate retries after timeout, abort, explicit nonRetryable error, or insufficient deadline budget
      if (!willConsiderRetry || scheduledRetryDelayMs === null) {
        break;
      }

      const waitStartedAt = Date.now();
      try {
        await waitAbortable(scheduledRetryDelayMs, signal);
        const waitedMs = Date.now() - waitStartedAt;
        entry.actualRetryDelayMs = waitedMs;
        const updatedActualDelay = attemptHistory.reduce((sum, a) => sum + (a.actualRetryDelayMs || 0), 0);
        lastDiagnostics.actualRetryDelayMs = updatedActualDelay;
        lastDiagnostics.waitDurationMs = updatedActualDelay + preAttemptCooldownWaitMs + llmInternalWaitMs;
        lastDiagnostics.attemptHistory = [...attemptHistory];
      } catch (waitErr) {
        const waitedMs = Date.now() - waitStartedAt;
        entry.actualRetryDelayMs = waitedMs;
        entry.retryStoppedReason = 'timeout_or_abort';
        lastError = waitErr;
        if (signal?.aborted) {
          timedOut = timedOut || signal?.reason?.code === 'AGENT_TIMEOUT';
        }
        const updatedActualDelay = attemptHistory.reduce((sum, a) => sum + (a.actualRetryDelayMs || 0), 0);
        lastDiagnostics.actualRetryDelayMs = updatedActualDelay;
        lastDiagnostics.waitDurationMs = updatedActualDelay + preAttemptCooldownWaitMs + llmInternalWaitMs;
        lastDiagnostics.retryStoppedReason = 'timeout_or_abort';
        lastDiagnostics.attemptHistory = [...attemptHistory];
        break;
      }
    }
  }

  return {
    ok: false,
    value: null,
    attemptCount: Math.max(1, attempt),
    durationMs: Date.now() - startAll,
    timedOut,
    error: lastError?.message || `${agentName} execution failed.`,
    diagnostics: lastDiagnostics
  };
}

/**
 * Safely parses the first JSON object from an LLM completion string.
 */
export function parseJsonObjectFromText(content) {
  if (typeof content !== 'string' || !content.trim()) return null;
  const trimmed = content.trim();

  try {
    const direct = JSON.parse(trimmed);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct;
    }
  } catch {
    // Fall through to block extraction
  }

  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  try {
    const sliced = trimmed.slice(start, end + 1);
    const parsed = JSON.parse(sliced);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Executes a structured prompt against Groq (via llmService) or an injected llmFn,
 * always keeping tool calling OFF (`enableTools: false`) and honoring `signal` cancellation.
 * When neither `llmFn` nor `GROQ_API_KEY` is configured, returns `{ mode: 'unconfigured' }`
 * cleanly so agents avoid wasting cycles or fabricating JSON.
 */
export async function invokeStructuredAgentLlm({
  systemPrompt,
  userMessage,
  memoryContext = [],
  competitorData = null,
  llmFn = null,
  signal = null,
  maxTokens = 2400,
  reasoningEffort = null,
  responseFormat = { type: 'json_object' },
  rateLimitCoordinator = sharedGroqRateLimitCoordinator,
  quotaKey = null
}) {
  if (signal?.aborted) {
    const abortErr = new Error('Agent LLM invocation aborted.');
    abortErr.name = 'AbortError';
    abortErr.code = 'ABORT_ERR';
    throw abortErr;
  }

  if (typeof llmFn !== 'function' && !isGroqConfigured()) {
    return {
      mode: 'unconfigured',
      provider: null,
      rawContent: null,
      parsed: null,
      diagnostics: null
    };
  }

  const startedAt = Date.now();
  const activeCall = typeof llmFn === 'function' ? llmFn : llmService.generateCompletion;
  const res = await activeCall({
    systemPrompt,
    userMessage,
    memoryContext,
    competitorData,
    enableTools: false,
    maxTokens,
    ...(responseFormat ? { responseFormat } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(signal ? { signal } : {}),
    ...(typeof llmFn !== 'function' && rateLimitCoordinator ? { rateLimitCoordinator } : {}),
    ...(typeof llmFn !== 'function' && quotaKey ? { quotaKey } : {})
  });
  const callDurationMs = Date.now() - startedAt;

  if (signal?.aborted) {
    const abortErr = new Error('Agent LLM invocation timed out or cancelled.');
    abortErr.name = 'AbortError';
    abortErr.code = 'ABORT_ERR';
    throw abortErr;
  }

  // Guard against Groq falling back silently to Markdown local fallback on runtime API errors
  if (res?.ok === false || res?.isFallback === true || (typeof res?.provider === 'string' && res.provider.startsWith('CompIntel Local Fallback'))) {
    const errDetails = res?.errorDetails || null;
    const diagnostics = {
      provider: errDetails?.provider || res?.provider || 'Groq SDK',
      model: errDetails?.model || res?.model || null,
      httpStatus: errDetails?.httpStatus ?? null,
      errorCategory: errDetails?.errorCategory || 'provider_fallback',
      retryable: errDetails ? Boolean(errDetails.retryable) : true,
      retryAfterMs: errDetails?.retryAfterMs ?? null,
      waitDurationMs: errDetails?.waitDurationMs ?? 0,
      cooldownSkipped: Boolean(errDetails?.cooldownSkipped),
      retryStoppedReason: errDetails?.retryStoppedReason ?? null,
      requestDuration: errDetails?.requestDurationMs ?? callDurationMs,
      finishReason: errDetails?.finishReason ?? res?.finishReason ?? null,
      tokenUsage: sanitizeTokenUsage(errDetails?.tokenUsage || res?.usage)
    };
    const detailPrefix = errDetails?.safeMessage ? `${errDetails.safeMessage} ` : 'Upstream LLM provider unavailable; ';
    throw new AgentProviderError(
      `${detailPrefix}local fallback markdown returned instead of structured JSON.`,
      diagnostics
    );
  }

  const parsed = parseJsonObjectFromText(res?.content || '');
  if (!parsed) {
    throw new AgentProviderError(
      'LLM returned malformed or non-JSON structured output.',
      {
        provider: res?.provider || 'Groq SDK',
        model: res?.model || null,
        httpStatus: res?.httpStatus ?? 200,
        errorCategory: 'malformed_json',
        retryable: true,
        retryAfterMs: null,
        waitDurationMs: res?.waitDurationMs ?? 0,
        requestDuration: res?.requestDurationMs ?? callDurationMs,
        finishReason: res?.finishReason ?? null,
        tokenUsage: sanitizeTokenUsage(res?.usage)
      }
    );
  }

  return {
    mode: 'llm',
    provider: res?.provider || 'Groq SDK',
    rawContent: res?.content || '',
    parsed,
    diagnostics: {
      provider: res?.provider || 'Groq SDK',
      model: res?.model || null,
      httpStatus: res?.httpStatus ?? 200,
      errorCategory: null,
      retryable: null,
      retryAfterMs: null,
      waitDurationMs: res?.waitDurationMs ?? 0,
      requestDuration: res?.requestDurationMs ?? callDurationMs,
      finishReason: res?.finishReason ?? null,
      tokenUsage: sanitizeTokenUsage(res?.usage)
    }
  };
}
