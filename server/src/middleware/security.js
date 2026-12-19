/**
 * CompIntel AI - Security Middleware (CORS, Headers, Rate Limiting, Cookie Session/CSRF, Write/Debug Auth)
 */

import crypto from 'crypto';

const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const SESSION_COOKIE_NAME = 'compintel_sid';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const MIN_PRODUCTION_ADMIN_KEY_LEN = 24;

const PLACEHOLDER_ADMIN_KEYS = new Set([
  '',
  'your_admin_api_key_here',
  'PASTE_YOUR_ADMIN_KEY_HERE'
]);

const WEAK_PRODUCTION_ADMIN_KEYS = new Set([
  ...PLACEHOLDER_ADMIN_KEYS,
  'changeme',
  'change-me',
  'secret',
  'admin',
  'password'
]);

const sessionStore = new Map();

const sessionCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [sid, session] of sessionStore.entries()) {
    if (session.expiresAt <= now) {
      sessionStore.delete(sid);
    }
  }
}, 15 * 60 * 1000);

if (typeof sessionCleanupTimer.unref === 'function') {
  sessionCleanupTimer.unref();
}

export function clearAllSessions() {
  sessionStore.clear();
}

/**
 * Returns configured ADMIN_API_KEY if non-empty and non-placeholder.
 */
export function getConfiguredAdminKey() {
  const raw = (process.env.ADMIN_API_KEY || '').trim();
  if (!raw || PLACEHOLDER_ADMIN_KEYS.has(raw)) {
    return '';
  }
  return raw;
}

/**
 * Returns normalized list of allowed CORS origins from ALLOWED_ORIGINS env var.
 * Rejects wildcard (`*`) entries so credentialed CORS never turns permissive.
 */
export function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS;
  if (!raw || !raw.trim()) {
    return process.env.NODE_ENV === 'production' ? [] : DEFAULT_ALLOWED_ORIGINS;
  }
  return raw
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter((o) => Boolean(o) && o !== '*');
}

/**
 * Validates mandatory production security & database settings before listening.
 * Never weakens controls in production.
 */
export function validateProductionStartupConfig(env = process.env, { hasBuiltClient = false } = {}) {
  const errors = [];
  const warnings = [];
  const nodeEnv = (env.NODE_ENV || 'development').trim().toLowerCase();

  if (nodeEnv !== 'production') {
    return { valid: true, mode: nodeEnv, errors, warnings };
  }

  const adminKey = (env.ADMIN_API_KEY || '').trim();
  if (!adminKey || WEAK_PRODUCTION_ADMIN_KEYS.has(adminKey.toLowerCase())) {
    errors.push('ADMIN_API_KEY is missing or uses a weak/placeholder value.');
  } else if (adminKey.length < MIN_PRODUCTION_ADMIN_KEY_LEN) {
    errors.push(`ADMIN_API_KEY must be at least ${MIN_PRODUCTION_ADMIN_KEY_LEN} characters in production.`);
  }

  const dbUrl = (env.DATABASE_URL || '').trim();
  if (!dbUrl || (!dbUrl.startsWith('postgresql://') && !dbUrl.startsWith('postgres://'))) {
    errors.push('DATABASE_URL must be configured with a postgresql:// connection string in production.');
  }

  if (env.ENABLE_DEBUG_ENDPOINTS === 'true') {
    errors.push('ENABLE_DEBUG_ENDPOINTS=true is forbidden in production.');
  }

  const rawOrigins = (env.ALLOWED_ORIGINS || '').trim();
  if (rawOrigins.split(',').map((s) => s.trim()).includes('*')) {
    errors.push('ALLOWED_ORIGINS cannot contain wildcard "*" with credentialed sessions.');
  }

  const unifiedClientServing = env.SERVE_CLIENT === 'true' || (env.SERVE_CLIENT !== 'false' && hasBuiltClient);
  if (!rawOrigins && !unifiedClientServing) {
    warnings.push('ALLOWED_ORIGINS is empty in production; cross-origin browser requests will be denied unless SERVE_CLIENT=true.');
  }

  const sameSite = (env.COOKIE_SAME_SITE || 'Lax').trim().toLowerCase();
  if (sameSite === 'none' && !rawOrigins) {
    warnings.push('COOKIE_SAME_SITE=None requires HTTPS and explicit ALLOWED_ORIGINS.');
  }
  if (rawOrigins && sameSite === 'lax' && !unifiedClientServing) {
    warnings.push('ALLOWED_ORIGINS is configured without unified client serving while COOKIE_SAME_SITE=Lax; split cross-origin domains require COOKIE_SAME_SITE=None over HTTPS.');
  }

  return {
    valid: errors.length === 0,
    mode: nodeEnv,
    errors,
    warnings
  };
}

/**
 * Derives the effective origin of the current HTTP request (honoring X-Forwarded-Proto/Host
 * only when Express trust proxy is enabled) so same-origin browser requests succeed cleanly
 * without requiring redundant ALLOWED_ORIGINS duplication in unified deployments.
 */
export function getRequestOrigin(req) {
  if (!req) return null;
  const host = typeof req.get === 'function' ? req.get('host') : req.headers?.host;
  if (!host || typeof host !== 'string' || !host.trim()) return null;
  const proto = req.protocol || (req.secure ? 'https' : 'http');
  return `${proto}://${host.trim()}`.toLowerCase().replace(/\/$/, '');
}

/**
 * Strict CORS options denying unknown cross-origin browser requests while permitting
 * non-browser requests, explicit ALLOWED_ORIGINS entries, and verified same-origin requests.
 * Kept strictly separate from authentication/authorization.
 */
export function createCorsOptions(req = null) {
  const requestOrigin = getRequestOrigin(req);

  return {
    origin(origin, callback) {
      // Allow non-browser requests without an Origin header
      if (!origin) {
        return callback(null, true);
      }
      const normalizedOrigin = origin.trim().replace(/\/$/, '').toLowerCase();
      if (requestOrigin && normalizedOrigin === requestOrigin) {
        return callback(null, true);
      }
      const allowed = getAllowedOrigins();
      if (allowed.some((entry) => entry.toLowerCase() === normalizedOrigin)) {
        return callback(null, true);
      }
      const err = new Error(`CORS policy blocked origin '${origin}'.`);
      err.statusCode = 403;
      return callback(err, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key', 'x-csrf-token', 'x-request-id']
  };
}

/**
 * Request-aware CORS delegate for Express `cors(...)` middleware.
 */
export function createCorsOptionsDelegate() {
  return (req, callback) => {
    callback(null, createCorsOptions(req));
  };
}

/**
 * Adds standard HTTP security headers without external dependencies.
 */
export function securityHeadersMiddleware(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );

  if (req.path.startsWith('/api/auth') || req.path.startsWith('/api/hindsight/debug-memory')) {
    res.setHeader('Cache-Control', 'no-store');
  }

  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (process.env.NODE_ENV === 'production' && (req.secure || forwardedProto === 'https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  next();
}

/**
 * Lightweight bounded in-memory fixed-window rate limiter keyed by client IP.
 */
export function createRateLimiter({
  windowMs = 60_000,
  max = 30,
  maxEntries = 10_000,
  message = 'Too many requests, please try again later.'
} = {}) {
  const hits = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (entry.resetAt <= now) {
        hits.delete(key);
      }
    }
  }, windowMs);

  // Allow Node process / test runner to exit cleanly without hanging
  if (typeof cleanup.unref === 'function') {
    cleanup.unref();
  }

  return function rateLimitMiddleware(req, res, next) {
    // Allow bypassing rate limits only when explicitly requested in unit tests
    if (process.env.DISABLE_RATE_LIMIT === 'true' && process.env.NODE_ENV === 'test') {
      return next();
    }

    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    let entry = hits.get(clientIp);

    if (!entry || entry.resetAt <= now) {
      if (!entry && hits.size >= maxEntries) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey !== undefined) hits.delete(oldestKey);
      }
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(clientIp, entry);
    }

    entry.count += 1;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - entry.count)));

    if (entry.count > max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: message
      });
    }

    return next();
  };
}

/**
 * Constant-time string comparison using SHA-256 digests so lengths never leak.
 */
export function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Extracts API key from `x-api-key` or `Authorization: Bearer <token>`.
 */
function extractProvidedApiKey(req) {
  const headerKey = req.headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function parseCookies(req) {
  const raw = req.headers?.cookie;
  const cookies = {};
  if (typeof raw !== 'string' || !raw.trim()) return cookies;

  for (const part of raw.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function getSessionFromRequest(req) {
  const cookies = parseCookies(req);
  const sid = cookies[SESSION_COOKIE_NAME];
  if (!sid) return null;

  const session = sessionStore.get(sid);
  if (!session) return null;

  if (session.expiresAt <= Date.now()) {
    sessionStore.delete(sid);
    return null;
  }

  return { sid, ...session };
}

export function createAdminSession(candidateKey) {
  const adminKey = getConfiguredAdminKey();
  if (!adminKey) {
    return {
      ok: false,
      status: 503,
      error: 'Server write authentication is not configured (ADMIN_API_KEY missing).'
    };
  }

  if (typeof candidateKey !== 'string' || !candidateKey.trim()) {
    return {
      ok: false,
      status: 400,
      error: 'API key is required to establish an admin session.'
    };
  }

  if (!timingSafeEqualString(candidateKey.trim(), adminKey)) {
    return {
      ok: false,
      status: 403,
      error: 'Invalid admin credentials.'
    };
  }

  const sessionId = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;

  sessionStore.set(sessionId, {
    csrfToken,
    createdAt: now,
    expiresAt
  });

  return {
    ok: true,
    sessionId,
    csrfToken,
    expiresAt
  };
}

export function destroySessionFromRequest(req) {
  const cookies = parseCookies(req);
  const sid = cookies[SESSION_COOKIE_NAME];
  if (sid) {
    sessionStore.delete(sid);
  }
}

function resolveCookiePolicy(req) {
  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const isSecure = process.env.NODE_ENV === 'production' || Boolean(req?.secure) || forwardedProto === 'https';
  const requestedSameSite = (process.env.COOKIE_SAME_SITE || 'Lax').trim().toLowerCase();

  let sameSite = 'Lax';
  if (requestedSameSite === 'strict') sameSite = 'Strict';
  else if (requestedSameSite === 'none' && isSecure) sameSite = 'None';

  return { isSecure, sameSite };
}

export function buildSessionCookieHeader(sessionId, req) {
  const { isSecure, sameSite } = resolveCookiePolicy(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
    'HttpOnly',
    `SameSite=${sameSite}`,
    'Path=/',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(req) {
  const { isSecure, sameSite } = resolveCookiePolicy(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    `SameSite=${sameSite}`,
    'Path=/',
    'Max-Age=0'
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Verifies authentication via API key header (`x-api-key` / `Bearer`) or `HttpOnly` cookie session + CSRF token.
 * Never treats `Origin` or `Referer` headers as authentication.
 * Fails closed if ADMIN_API_KEY is not configured.
 */
function authenticateAdminRequest(req, { requireCsrfForSession = true } = {}) {
  const adminKey = getConfiguredAdminKey();
  if (!adminKey) {
    return {
      ok: false,
      status: 403,
      error: 'Operations are disabled until ADMIN_API_KEY is configured on the server.'
    };
  }

  const providedKey = extractProvidedApiKey(req);
  if (providedKey) {
    if (!timingSafeEqualString(providedKey, adminKey)) {
      return {
        ok: false,
        status: 403,
        error: 'Invalid API authorization token.'
      };
    }
    return { ok: true, method: 'api-key' };
  }

  const session = getSessionFromRequest(req);
  if (session) {
    if (requireCsrfForSession) {
      const providedCsrf = typeof req.headers['x-csrf-token'] === 'string'
        ? req.headers['x-csrf-token'].trim()
        : '';
      if (!providedCsrf || !timingSafeEqualString(providedCsrf, session.csrfToken)) {
        return {
          ok: false,
          status: 403,
          error: 'Missing or invalid CSRF token for cookie-authenticated request.'
        };
      }
    }
    return { ok: true, method: 'session-cookie', session };
  }

  return {
    ok: false,
    status: 401,
    error: 'Authentication required. Start an admin session or provide a valid x-api-key / Bearer token.'
  };
}

/**
 * Authorization guard for write endpoints (POST /api/events, POST /api/competitors/:id/research).
 */
export function requireWriteAuth(req, res, next) {
  const auth = authenticateAdminRequest(req, { requireCsrfForSession: true });
  if (!auth.ok) {
    return res.status(auth.status).json({
      success: false,
      error: auth.error
    });
  }
  return next();
}

/**
 * Protects internal diagnostic endpoints from public access.
 * - Always disabled in production.
 * - Always disabled unless ENABLE_DEBUG_ENDPOINTS === 'true'.
 * - Requires ADMIN_API_KEY to be configured and valid credentials (header or session cookie).
 */
export function protectDebugEndpoint(req, res, next) {
  if (process.env.NODE_ENV === 'production' || process.env.ENABLE_DEBUG_ENDPOINTS !== 'true') {
    return res.status(403).json({
      success: false,
      error: 'Debug endpoint is disabled.'
    });
  }

  const auth = authenticateAdminRequest(req, { requireCsrfForSession: false });
  if (!auth.ok) {
    return res.status(auth.status).json({
      success: false,
      error: auth.error
    });
  }

  return next();
}
