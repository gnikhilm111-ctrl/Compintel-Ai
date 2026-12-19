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

import { llmService, isGroqConfigured } from '../services/llmService.js';

export class AgentTimeoutError extends Error {
  constructor(agentName, timeoutMs) {
    super(`${agentName} timed out after ${timeoutMs}ms.`);
    this.name = 'AgentTimeoutError';
    this.code = 'AGENT_TIMEOUT';
  }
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
  signal = null
}) {
  const startAll = Date.now();
  const maxAttempts = Math.max(1, Math.min(3, 1 + Number(maxRetries || 0)));
  let attempt = 0;
  let lastError = null;
  let timedOut = false;

  while (attempt < maxAttempts) {
    if (signal?.aborted) {
      lastError = lastError || new Error(`${agentName} cancelled.`);
      break;
    }

    attempt += 1;
    try {
      const value = await runWithTimeout(
        ({ signal: attemptSignal }) => taskFn({ attempt, signal: attemptSignal }),
        timeoutMs,
        agentName,
        signal
      );
      return {
        ok: true,
        value,
        attemptCount: attempt,
        durationMs: Date.now() - startAll,
        timedOut: false,
        error: null
      };
    } catch (err) {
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

      // Never launch duplicate retries after timeout, abort, or explicit nonRetryable failure
      if (isAbortOrTimeout || err?.nonRetryable === true) {
        break;
      }
    }
  }

  return {
    ok: false,
    value: null,
    attemptCount: attempt,
    durationMs: Date.now() - startAll,
    timedOut,
    error: lastError?.message || `${agentName} execution failed.`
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
  signal = null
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
      parsed: null
    };
  }

  const activeCall = typeof llmFn === 'function' ? llmFn : llmService.generateCompletion;
  const res = await activeCall({
    systemPrompt,
    userMessage,
    memoryContext,
    competitorData,
    enableTools: false,
    maxTokens: 3000,
    ...(signal ? { signal } : {})
  });

  if (signal?.aborted) {
    const abortErr = new Error('Agent LLM invocation timed out or cancelled.');
    abortErr.name = 'AbortError';
    abortErr.code = 'ABORT_ERR';
    throw abortErr;
  }

  // Guard against Groq falling back silently to Markdown local fallback on runtime API errors
  if (res?.ok === false || res?.isFallback === true || (typeof res?.provider === 'string' && res.provider.startsWith('CompIntel Local Fallback'))) {
    throw new Error('Upstream LLM provider unavailable; local fallback markdown returned instead of structured JSON.');
  }

  const parsed = parseJsonObjectFromText(res?.content || '');
  if (!parsed) {
    throw new Error('LLM returned malformed or non-JSON structured output.');
  }

  return {
    mode: 'llm',
    provider: res?.provider || 'Groq SDK',
    rawContent: res?.content || '',
    parsed
  };
}
