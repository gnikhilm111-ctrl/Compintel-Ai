/**
 * CompIntel AI - Server-Managed Session Authentication Routes
 */

import express from 'express';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createAdminSession,
  createRateLimiter,
  destroySessionFromRequest,
  getConfiguredAdminKey,
  getSessionFromRequest,
  timingSafeEqualString
} from '../middleware/security.js';

const router = express.Router();

const authRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 15,
  message: 'Too many authentication attempts. Please wait and try again.'
});

/**
 * GET /api/auth/session
 * Returns whether the current browser has an active HttpOnly admin session.
 * Never exposes ADMIN_API_KEY.
 */
router.get('/session', (req, res) => {
  const configured = Boolean(getConfiguredAdminKey());
  const session = configured ? getSessionFromRequest(req) : null;

  res.json({
    success: true,
    configured,
    authenticated: Boolean(session),
    csrfToken: session ? session.csrfToken : null
  });
});

/**
 * POST /api/auth/session
 * Verifies admin credential on the server and sets an HttpOnly session cookie + CSRF token.
 */
router.post('/session', authRateLimiter, (req, res) => {
  const { apiKey } = req.body || {};
  const result = createAdminSession(apiKey);

  if (!result.ok) {
    return res.status(result.status).json({
      success: false,
      error: result.error
    });
  }

  res.setHeader('Set-Cookie', buildSessionCookieHeader(result.sessionId, req));
  return res.json({
    success: true,
    authenticated: true,
    csrfToken: result.csrfToken,
    expiresAt: new Date(result.expiresAt).toISOString()
  });
});

/**
 * POST /api/auth/logout
 * Terminates the active HttpOnly session (verifies CSRF when a session is active).
 */
router.post('/logout', (req, res) => {
  const session = getSessionFromRequest(req);
  if (session) {
    const providedCsrf = typeof req.headers['x-csrf-token'] === 'string'
      ? req.headers['x-csrf-token'].trim()
      : '';
    if (!providedCsrf || !timingSafeEqualString(providedCsrf, session.csrfToken)) {
      return res.status(403).json({
        success: false,
        error: 'Missing or invalid CSRF token.'
      });
    }
    destroySessionFromRequest(req);
  }

  res.setHeader('Set-Cookie', buildClearSessionCookieHeader(req));
  return res.json({
    success: true,
    authenticated: false
  });
});

export default router;
