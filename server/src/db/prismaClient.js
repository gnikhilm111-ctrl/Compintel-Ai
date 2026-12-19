/**
 * CompIntel AI - PostgreSQL / Prisma Client Manager
 *
 * Manages the canonical PrismaClient connection without exposing DATABASE_URL
 * credentials in logs or API responses. Supports test dependency injection via
 * `setPrismaClientForTest` for deterministic unit/integration testing.
 */

import { PrismaClient } from '@prisma/client';
import { logger, redactSensitiveString } from '../utils/logger.js';

let prismaInstance = null;
let testPrismaOverride = null;

const TX_STATE_SYMBOL = Symbol('compintel.prisma.txState');

export class DatabaseUnavailableError extends Error {
  constructor(message = 'PostgreSQL database is unavailable.', code = 'DATABASE_UNAVAILABLE') {
    super(message);
    this.name = 'DatabaseUnavailableError';
    this.code = code;
    this.statusCode = 503;
  }
}

export class TransactionLifecycleError extends Error {
  constructor(
    message = 'Transaction client cannot be used after its transaction lifecycle has ended.',
    code = 'TRANSACTION_CLOSED'
  ) {
    super(message);
    this.name = 'TransactionLifecycleError';
    this.code = code;
    this.statusCode = 500;
  }
}

/**
 * Distinguishes a root PrismaClient (which exposes `$transaction`) from an interactive
 * Prisma transaction client (`tx`, which lacks `$transaction` or carries TX_STATE_SYMBOL).
 */
export function isTransactionClient(client) {
  if (!client || typeof client !== 'object') return false;
  if (client[TX_STATE_SYMBOL]) return true;
  if (typeof client.$transaction === 'function') return false;
  return Boolean(
    typeof client.researchSource === 'object' ||
    typeof client.competitiveEvent === 'object' ||
    typeof client.competitor === 'object'
  );
}

/**
 * Asserts that a guarded transaction client is still active before issuing queries.
 */
export function assertTransactionActive(client) {
  const state = client?.[TX_STATE_SYMBOL];
  if (state && !state.active) {
    throw new TransactionLifecycleError(
      `Prisma transaction client is no longer active (${state.closedReason || 'closed'}).`
    );
  }
}

/**
 * Wraps a raw Prisma transaction client (`tx`) with lifecycle tracking so any attempt
 * to use `tx` after commit, rollback, or timeout fails immediately and predictably.
 */
export function createGuardedTransactionClient(rawTx, { timeoutMs = null } = {}) {
  if (!rawTx || typeof rawTx !== 'object') {
    throw new TypeError('Expected a Prisma transaction client object.');
  }
  if (rawTx[TX_STATE_SYMBOL]) {
    return { tx: rawTx, state: rawTx[TX_STATE_SYMBOL], close: () => {} };
  }

  const state = {
    active: true,
    closedReason: null,
    startedAt: Date.now()
  };

  let expiryTimer = null;
  if (Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0) {
    expiryTimer = setTimeout(() => {
      if (state.active) {
        state.active = false;
        state.closedReason = `expired after ${Number(timeoutMs)}ms`;
      }
    }, Number(timeoutMs));
    if (typeof expiryTimer.unref === 'function') {
      expiryTimer.unref();
    }
  }

  const close = (reason = 'completed') => {
    if (expiryTimer) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    if (state.active) {
      state.active = false;
      state.closedReason = reason;
    }
  };

  const wrapDelegate = (delegate) => new Proxy(delegate, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args) => {
        if (!state.active) {
          return Promise.reject(
            new TransactionLifecycleError(
              `Prisma transaction client is no longer active (${state.closedReason || 'closed'}).`
            )
          );
        }
        return value.apply(target, args);
      };
    }
  });

  const guardedTx = new Proxy(rawTx, {
    get(target, prop, receiver) {
      if (prop === TX_STATE_SYMBOL) return state;
      // Transaction clients must never be treated as root PrismaClients or start nested $transaction
      if (prop === '$transaction' || prop === '$connect' || prop === '$disconnect' || prop === '_isMockPrisma') {
        return undefined;
      }
      const value = Reflect.get(target, prop, receiver);
      if (typeof value === 'function') {
        return (...args) => {
          if (!state.active) {
            return Promise.reject(
              new TransactionLifecycleError(
                `Prisma transaction client is no longer active (${state.closedReason || 'closed'}).`
              )
            );
          }
          return value.apply(target, args);
        };
      }
      if (value && typeof value === 'object') {
        return wrapDelegate(value);
      }
      return value;
    }
  });

  return { tx: guardedTx, state, close };
}

/**
 * Executes a short-lived interactive transaction on a root PrismaClient, or reuses
 * an already-active transaction client without nesting `$transaction`.
 */
export async function runInTransaction(fn, { db = null, maxWait = 5_000, timeout = 10_000 } = {}) {
  const target = db || getPrismaClient();

  if (isTransactionClient(target)) {
    assertTransactionActive(target);
    return fn(target);
  }

  return target.$transaction(
    async (rawTx) => {
      const { tx, close } = createGuardedTransactionClient(rawTx, { timeoutMs: timeout });
      try {
        return await fn(tx);
      } catch (err) {
        close('rolled_back');
        throw err;
      } finally {
        close('completed');
      }
    },
    { maxWait, timeout }
  );
}

/**
 * Executes a list of independent Prisma write operations atomically in a single
 * non-interactive batch `$transaction([...])` when using a root PrismaClient,
 * avoiding Prisma interactive transaction IDs and timeouts entirely.
 * When passed an active transaction client (`tx`), executes sequentially on `tx`.
 */
export async function runBatchTransaction(stepFactories = [], { db = null } = {}) {
  if (!Array.isArray(stepFactories) || stepFactories.length === 0) {
    return [];
  }

  const target = db || getPrismaClient();

  if (isTransactionClient(target)) {
    assertTransactionActive(target);
    const results = [];
    for (const step of stepFactories) {
      assertTransactionActive(target);
      results.push(await step(target));
    }
    return results;
  }

  if (target._isMockPrisma) {
    return target.$transaction(async (rawTx) => {
      const { tx, close } = createGuardedTransactionClient(rawTx);
      try {
        const results = [];
        for (const step of stepFactories) {
          assertTransactionActive(tx);
          results.push(await step(tx));
        }
        return results;
      } catch (err) {
        close('rolled_back');
        throw err;
      } finally {
        close('completed');
      }
    });
  }

  const ops = stepFactories.map((step) => step(target));
  return target.$transaction(ops);
}

export function isDatabaseConfigured() {
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url || url === 'YOUR_DATABASE_URL') return false;
  return url.startsWith('postgresql://') || url.startsWith('postgres://');
}

export function setPrismaClientForTest(mockClient) {
  testPrismaOverride = mockClient || null;
}

export function getPrismaClient() {
  if (testPrismaOverride) {
    return testPrismaOverride;
  }

  if (!isDatabaseConfigured()) {
    throw new DatabaseUnavailableError(
      'Database is not configured. Set DATABASE_URL in server/.env and run Prisma migrations.',
      'DATABASE_UNCONFIGURED'
    );
  }

  if (!prismaInstance) {
    prismaInstance = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error']
    });
  }

  return prismaInstance;
}

export async function checkDatabaseHealth() {
  if (testPrismaOverride) {
    return {
      status: 'connected',
      engine: 'postgresql-test-mock'
    };
  }

  if (!isDatabaseConfigured()) {
    return {
      status: 'unconfigured',
      engine: 'postgresql',
      message: 'DATABASE_URL is not configured.'
    };
  }

  try {
    const client = getPrismaClient();
    await client.$queryRaw`SELECT 1`;
    return {
      status: 'connected',
      engine: 'postgresql'
    };
  } catch (err) {
    logger.error('[Database] PostgreSQL health check failed:', { code: err?.code, message: err?.message });
    return {
      status: 'error',
      engine: 'postgresql',
      error: 'Database connection check failed.'
    };
  }
}

export async function disconnectDatabase() {
  if (prismaInstance) {
    await prismaInstance.$disconnect();
    prismaInstance = null;
  }
}

/**
 * Translates low-level Prisma/PostgreSQL connection errors into safe HTTP-friendly errors
 * while preserving the original Prisma error metadata (`code`, `cause`, `prismaMeta`,
 * sanitized `originalMessage`), especially for `P2028` transaction errors.
 */
export function wrapDatabaseError(err, fallbackMessage = 'Database operation failed.') {
  if (err instanceof DatabaseUnavailableError || err instanceof TransactionLifecycleError) {
    return err;
  }
  const code = err?.code || err?.errorCode || null;
  const rawMsg = String(err?.message || '');
  const sanitizedMsg = redactSensitiveString(rawMsg).trim();

  if (err?.statusCode) {
    if (err.cause === undefined && err.originalMessage === undefined && code) {
      err.prismaCode = code;
    }
    return err;
  }

  const attachPrismaMetadata = (targetErr) => {
    targetErr.prismaCode = code;
    targetErr.prismaMeta = err?.meta ?? null;
    targetErr.originalMessage = sanitizedMsg || null;
    return targetErr;
  };

  if (code === 'P2028' || /Transaction API error|Transaction not found/i.test(rawMsg)) {
    const compactDetail = sanitizedMsg
      ? sanitizedMsg.replace(/\s+/g, ' ').slice(0, 400)
      : 'Transaction API error: transaction expired or closed before completion.';
    const txErr = new Error(
      `Database transaction error (${code || 'P2028'}): ${compactDetail}`,
      { cause: err }
    );
    txErr.statusCode = 500;
    txErr.code = 'P2028';
    return attachPrismaMetadata(txErr);
  }
  if (
    code === 'P1001' ||
    code === 'P1002' ||
    code === 'P1003' ||
    code === 'P1008' ||
    code === 'P1017' ||
    code === 'P2024' ||
    err?.name === 'PrismaClientInitializationError' ||
    /Can't reach database server|Timed out fetching a new connection from the connection pool|ECONNREFUSED|ETIMEDOUT|Connection terminated/i.test(rawMsg)
  ) {
    const dbErr = new DatabaseUnavailableError(
      'PostgreSQL database connection unavailable.',
      code || 'P1001'
    );
    dbErr.cause = err;
    return attachPrismaMetadata(dbErr);
  }
  if (code === 'P2002') {
    const conflict = new Error('A record with the same unique identifier already exists.', { cause: err });
    conflict.statusCode = 409;
    conflict.code = code;
    return attachPrismaMetadata(conflict);
  }
  if (code === 'P2025') {
    const notFound = new Error('Requested record was not found.', { cause: err });
    notFound.statusCode = 404;
    notFound.code = code;
    return attachPrismaMetadata(notFound);
  }
  const wrapped = new Error(fallbackMessage, { cause: err });
  wrapped.statusCode = 500;
  wrapped.code = code || 'DB_ERROR';
  return attachPrismaMetadata(wrapped);
}
