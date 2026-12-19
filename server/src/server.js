/**
 * CompIntel AI - Express Server Entry Point
 */

import dotenv from 'dotenv';
dotenv.config();

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import authRouter from './routes/auth.js';
import competitorsRouter from './routes/competitors.js';
import eventsRouter from './routes/events.js';
import chatRouter from './routes/chat.js';
import analysisRouter, { handleGetStats } from './routes/analysis.js';
import intelligenceRouter from './routes/intelligence.js';
import { getHindsightHealth, hindsightMemoryService } from './services/hindsightMemoryService.js';
import { getConfiguredGroqModel, isGroqConfigured } from './services/llmService.js';
import { getResearchProviderStatus } from './services/researchProviderService.js';
import { checkDatabaseHealth, disconnectDatabase } from './db/prismaClient.js';
import { eventRepository } from './repositories/eventRepository.js';
import { logger } from './utils/logger.js';
import {
  createCorsOptionsDelegate,
  createRateLimiter,
  getConfiguredAdminKey,
  protectDebugEndpoint,
  securityHeadersMiddleware,
  validateProductionStartupConfig
} from './middleware/security.js';

export const app = express();
const PORT = process.env.PORT || 5000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIST_DIR = path.resolve(__dirname, '..', '..', 'client', 'dist');
const CLIENT_INDEX_HTML = path.join(CLIENT_DIST_DIR, 'index.html');

// Configure reverse-proxy trust for accurate req.ip & req.secure behind TLS proxies
const rawTrustProxy = (process.env.TRUST_PROXY || '').trim().toLowerCase();
if (rawTrustProxy === 'true' || rawTrustProxy === '1') {
  app.set('trust proxy', 1);
} else if (rawTrustProxy && rawTrustProxy !== 'false' && rawTrustProxy !== '0') {
  const hops = Number.parseInt(rawTrustProxy, 10);
  if (Number.isFinite(hops) && hops > 0) {
    app.set('trust proxy', hops);
  }
} else if (process.env.NODE_ENV === 'production' && rawTrustProxy !== 'false' && rawTrustProxy !== '0') {
  app.set('trust proxy', 1);
}

app.disable('x-powered-by');

const generalRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 120,
  message: 'API rate limit exceeded. Please try again shortly.'
});

// Correlation ID & structured request/response lifecycle logging
app.use((req, res, next) => {
  const incomingId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
  const requestId = /^[a-zA-Z0-9_-]{8,64}$/.test(incomingId) ? incomingId : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();
  logger.info(`${req.method} ${req.url}`, { requestId });

  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    if (res.statusCode >= 500) {
      logger.error(`Completed ${req.method} ${req.path}`, {
        requestId,
        statusCode: res.statusCode,
        durationMs
      });
    } else if (res.statusCode >= 400 && res.statusCode !== 404) {
      logger.warn(`Completed ${req.method} ${req.path}`, {
        requestId,
        statusCode: res.statusCode,
        durationMs
      });
    }
  });

  next();
});

// Security headers on all responses (HTML, static assets, and API)
app.use(securityHeadersMiddleware);

export function isClientServingEnabled() {
  const enabledByEnv =
    process.env.SERVE_CLIENT === 'true' ||
    (process.env.NODE_ENV === 'production' && process.env.SERVE_CLIENT !== 'false');
  return enabledByEnv && fs.existsSync(CLIENT_INDEX_HTML);
}

// Serve built React SPA static assets publicly BEFORE API CORS/auth/rate-limit middleware
// so browser <script type="module" crossorigin> and <link rel="stylesheet" crossorigin>
// requests never fail with 403 CORS errors.
const staticClientMiddleware = express.static(CLIENT_DIST_DIR, { maxAge: '1h', index: false });
app.use((req, res, next) => {
  if (!isClientServingEnabled() || req.path.startsWith('/api')) {
    return next();
  }
  return staticClientMiddleware(req, res, next);
});

// Return genuine 404 for missing files under /assets/* instead of falling through to SPA index.html
app.use('/assets', (req, res, next) => {
  if (!isClientServingEnabled()) return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  return res.status(404).json({
    success: false,
    error: `Static asset '/assets${req.path}' not found.`,
    requestId: req.requestId
  });
});

// API CORS & JSON Body Parsing (CORS allows same-origin and explicit ALLOWED_ORIGINS only)
app.use('/api', cors(createCorsOptionsDelegate()));
app.use(express.json({ limit: '100kb' }));

// Readiness Probe Endpoint (exempt from general API rate limit so orchestrator probes never receive 429)
app.get('/api/ready', async (req, res) => {
  const databaseHealth = await checkDatabaseHealth();
  const dbConnected = databaseHealth?.status === 'connected';
  const adminConfigured = Boolean(getConfiguredAdminKey());
  const isProd = process.env.NODE_ENV === 'production';
  const ready = dbConnected && (!isProd || adminConfigured);

  res.status(ready ? 200 : 503).json({
    success: ready,
    status: ready ? 'ready' : 'not_ready',
    checks: {
      database: databaseHealth?.status || 'unknown',
      adminAuth: adminConfigured ? 'configured' : 'unconfigured'
    },
    timestamp: new Date().toISOString()
  });
});

app.use('/api', generalRateLimiter);

// API Routes (AI rate limiting is enforced directly inside chat, analysis, and research routers)
app.use('/api/auth', authRouter);
app.use('/api/competitors', competitorsRouter);
app.use('/api/events', eventsRouter);
app.use('/api/chat', chatRouter);
app.use('/api/analysis', analysisRouter);
app.use('/api/intelligence', intelligenceRouter);
app.get('/api/stats', handleGetStats);

let cachedHealthHindsight = { key: '', result: null, expiresAt: 0 };
async function getCachedHindsightHealthForStatus() {
  const key = `${process.env.HINDSIGHT_API_KEY || ''}|${process.env.HINDSIGHT_BASE_URL || ''}|${process.env.HINDSIGHT_BANK_ID || ''}`;
  const now = Date.now();
  if (cachedHealthHindsight.result && cachedHealthHindsight.key === key && cachedHealthHindsight.expiresAt > now) {
    return cachedHealthHindsight.result;
  }
  const fresh = await getHindsightHealth();
  cachedHealthHindsight = { key, result: fresh, expiresAt: now + 15_000 };
  return fresh;
}

// Root Health Check Endpoint (liveness + dependency status summary)
app.get('/api/health', async (req, res) => {
  const [databaseHealth, hindsightHealth, hindsightSync] = await Promise.all([
    checkDatabaseHealth(),
    getCachedHindsightHealthForStatus(),
    eventRepository.getHindsightSyncSummary()
  ]);
  const groqActive = isGroqConfigured();
  const researchProvider = getResearchProviderStatus();
  const dbReady = databaseHealth?.status === 'connected';
  const authReady = process.env.NODE_ENV !== 'production' || Boolean(getConfiguredAdminKey());

  res.json({
    status: 'online',
    readiness: dbReady && authReady ? 'ready' : 'degraded',
    app: 'CompIntel AI',
    version: '1.0.0',
    llmProvider: groqActive ? `Groq API (${getConfiguredGroqModel()})` : 'Local Fallback (GROQ_API_KEY unconfigured)',
    groqConfigured: groqActive,
    researchProvider,
    database: databaseHealth,
    ...(hindsightSync ? { hindsightSync } : {}),
    hindsightCloud: hindsightHealth,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

// Explicit Hindsight Health Check Endpoint
app.get('/api/hindsight/health', async (req, res) => {
  const health = await getHindsightHealth();
  res.json(health);
});

// Protected Hindsight Memory Diagnostic Endpoint (disabled in production & requires valid auth)
app.get('/api/hindsight/debug-memory', protectDebugEndpoint, async (req, res) => {
  try {
    const testQuery = typeof req.query.query === 'string' && req.query.query.trim()
      ? req.query.query.trim().slice(0, 200)
      : 'enterprise security posture';
    const debugResult = await hindsightMemoryService.debugMemory(testQuery);
    res.json({
      success: true,
      data: debugResult
    });
  } catch (err) {
    const msg = process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message;
    res.status(500).json({
      success: false,
      error: msg
    });
  }
});

// Return consistent JSON 404 for unknown API paths
app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    error: `API endpoint '${req.method} ${req.path}' not found.`,
    requestId: req.requestId
  });
});

// Optional built React SPA HTML fallback for client-side routes when unified deployment is enabled
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api') || !isClientServingEnabled()) return next();
  return res.sendFile(CLIENT_INDEX_HTML);
});

// Error handling middleware (handles CORS errors, JSON parse errors, and unhandled exceptions)
app.use((err, req, res, next) => {
  const statusCode = err.statusCode || err.status || 500;
  logger.error(`Unhandled error on ${req.method} ${req.url}:`, {
    requestId: req.requestId,
    statusCode,
    error: err
  });

  const isProd = process.env.NODE_ENV === 'production';
  res.status(statusCode).json({
    success: false,
    requestId: req.requestId,
    error: statusCode === 400 && err.type === 'entity.parse.failed'
      ? 'Invalid JSON request payload.'
      : (isProd && statusCode >= 500 ? 'Internal Server Error' : (err.message || 'Internal Server Error'))
  });
});

const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : '';

if (__filename === entryFile) {
  const startupCheck = validateProductionStartupConfig(process.env, {
    hasBuiltClient: fs.existsSync(CLIENT_INDEX_HTML)
  });
  for (const warning of startupCheck.warnings) {
    logger.warn(`[StartupConfig] ${warning}`);
  }
  if (!startupCheck.valid) {
    logger.error('[StartupConfig] Fatal production configuration errors detected. Refusing to start.', {
      errors: startupCheck.errors
    });
    process.exit(1);
  }

  const server = app.listen(PORT, () => {
    logger.info(`=================================================`);
    logger.info(`CompIntel AI Backend Server listening on port ${PORT} (env=${startupCheck.mode})`);
    logger.info(`Health Check: http://localhost:${PORT}/api/health | Readiness: /api/ready`);
    if (isClientServingEnabled()) {
      logger.info(`Serving built React SPA from ${CLIENT_DIST_DIR}`);
    }
    logger.info(`=================================================`);
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}; closing HTTP server and disconnecting PostgreSQL...`);

    const forceTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out after 10s; forcing exit.');
      process.exit(1);
    }, 10_000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();

    server.close(async () => {
      await disconnectDatabase().catch(() => {});
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

export default app;
