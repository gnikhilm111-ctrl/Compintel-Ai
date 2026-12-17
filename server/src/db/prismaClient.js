/**
 * CompIntel AI - PostgreSQL / Prisma Client Manager
 *
 * Manages the canonical PrismaClient connection without exposing DATABASE_URL
 * credentials in logs or API responses. Supports test dependency injection via
 * `setPrismaClientForTest` for deterministic unit/integration testing.
 */

import { PrismaClient } from '@prisma/client';
import { logger } from '../utils/logger.js';

let prismaInstance = null;
let testPrismaOverride = null;

export class DatabaseUnavailableError extends Error {
  constructor(message = 'PostgreSQL database is unavailable.', code = 'DATABASE_UNAVAILABLE') {
    super(message);
    this.name = 'DatabaseUnavailableError';
    this.code = code;
    this.statusCode = 503;
  }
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
 * Translates low-level Prisma/PostgreSQL connection errors into safe HTTP-friendly errors.
 */
export function wrapDatabaseError(err, fallbackMessage = 'Database operation failed.') {
  if (err instanceof DatabaseUnavailableError || err?.statusCode) {
    return err;
  }
  const code = err?.code || err?.errorCode;
  const msg = String(err?.message || '');
  if (
    code === 'P1001' ||
    code === 'P1002' ||
    code === 'P1003' ||
    code === 'P1008' ||
    code === 'P1017' ||
    code === 'P2024' ||
    err?.name === 'PrismaClientInitializationError' ||
    /Can't reach database server|Timed out fetching a new connection from the connection pool|ECONNREFUSED|ETIMEDOUT|Connection terminated/i.test(msg)
  ) {
    return new DatabaseUnavailableError('PostgreSQL database connection unavailable.', code || 'P1001');
  }
  if (code === 'P2002') {
    const conflict = new Error('A record with the same unique identifier already exists.');
    conflict.statusCode = 409;
    conflict.code = code;
    return conflict;
  }
  if (code === 'P2025') {
    const notFound = new Error('Requested record was not found.');
    notFound.statusCode = 404;
    notFound.code = code;
    return notFound;
  }
  const wrapped = new Error(fallbackMessage);
  wrapped.statusCode = 500;
  wrapped.code = code || 'DB_ERROR';
  return wrapped;
}
