/**
 * CompIntel AI - Server Structured Logger & Secret Redaction Utility
 *
 * Ensures sensitive credentials (`apiKey`, `authorization`, `cookie`, PostgreSQL URLs,
 * Bearer tokens, provider keys) are redacted before writing logs.
 * Emits single-line JSON logs when NODE_ENV=production or LOG_FORMAT=json.
 */

const SENSITIVE_KEY_PATTERN = /(pass(word)?|secret|token|api[-_]?key|authorization|cookie|connection[-_]?string|database[-_]?url|dsn)/i;

export function redactSensitiveString(value) {
  if (typeof value !== 'string') return value;
  return value
    // PostgreSQL/Redis/AMQP connection URLs with credentials
    .replace(/((?:postgres(?:ql)?|redis|amqp|mysql):\/\/[^:\s/]+:)([^@\s]+)(@)/gi, '$1[REDACTED]$3')
    // Authorization headers / Bearer tokens
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    // Common vendor key prefixes
    .replace(/\b(gsk_[A-Za-z0-9_-]{8,}|tvly-[A-Za-z0-9_-]{8,}|BSA[A-Za-z0-9_-]{8,}|hsk_[A-Za-z0-9_-]{8,})\b/gi, '[REDACTED_KEY]');
}

export function redactMetadata(value, depth = 0, seen = new WeakSet()) {
  if (depth > 5) return '[Truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;

  if (value instanceof Error) {
    const out = {
      name: value.name || 'Error',
      message: redactSensitiveString(value.message || 'Unknown error'),
      ...(value.code ? { code: value.code } : {}),
      ...(value.statusCode ? { statusCode: value.statusCode } : {})
    };
    if (process.env.NODE_ENV !== 'production' && value.stack) {
      out.stack = redactSensitiveString(String(value.stack)).split('\n').slice(0, 6).join('\n');
    }
    return out;
  }

  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactMetadata(item, depth + 1, seen));
  }

  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = v ? '[REDACTED]' : v;
      } else {
        out[k] = redactMetadata(v, depth + 1, seen);
      }
    }
    return out;
  }

  return String(value);
}

function shouldEmitJson() {
  const fmt = (process.env.LOG_FORMAT || '').trim().toLowerCase();
  if (fmt === 'json') return true;
  if (fmt === 'text') return false;
  return process.env.NODE_ENV === 'production';
}

function writeLog(level, msg, meta = {}, channel = 'stdout') {
  const timestamp = new Date().toISOString();
  const safeMsg = redactSensitiveString(String(msg ?? ''));
  const hasMeta = meta !== undefined && meta !== null && (
    meta instanceof Error ||
    (typeof meta === 'object' ? Object.keys(meta).length > 0 : Boolean(meta))
  );
  const safeMeta = hasMeta ? redactMetadata(meta) : undefined;

  if (shouldEmitJson()) {
    const payload = JSON.stringify({
      timestamp,
      level,
      message: safeMsg,
      ...(safeMeta !== undefined ? { meta: safeMeta } : {})
    });
    if (channel === 'stderr') console.error(payload);
    else if (channel === 'warn') console.warn(payload);
    else console.log(payload);
    return;
  }

  const suffix = safeMeta !== undefined
    ? (typeof safeMeta === 'string' ? safeMeta : JSON.stringify(safeMeta))
    : '';
  const line = `[${level.toUpperCase()}] [${timestamp}] ${safeMsg}`;
  if (channel === 'stderr') console.error(line, suffix);
  else if (channel === 'warn') console.warn(line, suffix);
  else console.log(line, suffix);
}

export const logger = {
  info: (msg, meta = {}) => writeLog('info', msg, meta, 'stdout'),
  warn: (msg, meta = {}) => writeLog('warn', msg, meta, 'warn'),
  error: (msg, error = {}) => writeLog('error', msg, error, 'stderr'),
  agent: (agentName, msg, data = {}) => {
    const safeAgent = String(agentName || 'agent').toUpperCase();
    writeLog(`agent:${safeAgent}`, msg, data, 'stdout');
  }
};
