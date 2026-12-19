/**
 * CompIntel AI - Event Service
 * Canonical persistence in PostgreSQL, with observable non-blocking Hindsight sync & reconciliation.
 */

import { competitorRepository } from '../repositories/competitorRepository.js';
import { eventRepository } from '../repositories/eventRepository.js';
import { hindsightMemoryService, isHindsightConfigured } from './hindsightMemoryService.js';
import { logger } from '../utils/logger.js';

function sanitizeSyncErrorMessage(err) {
  return String(err?.message || 'Hindsight sync failed.')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 400);
}

/**
 * Attempts to synchronize a persisted PostgreSQL event to Hindsight Cloud without ever failing
 * the primary database operation. Records sync outcome cleanly in PostgreSQL for observability and retry.
 */
export async function syncEventWithHindsightObservability(savedEvent) {
  if (!savedEvent?.id) return savedEvent;

  if (!isHindsightConfigured()) {
    await eventRepository.markHindsightSyncFailure(
      savedEvent.id,
      'HINDSIGHT_API_KEY is not configured.',
      'unconfigured'
    );
    return {
      ...savedEvent,
      hindsightSyncStatus: 'unconfigured',
      hindsightSyncError: 'HINDSIGHT_API_KEY is not configured.',
      hindsightSyncAttempts: (savedEvent.hindsightSyncAttempts || 0) + 1
    };
  }

  try {
    const syncRes = await hindsightMemoryService.syncEventToHindsight(savedEvent);
    const memoryId = syncRes?.id ? String(syncRes.id) : savedEvent.id;
    await eventRepository.markHindsightSynced(savedEvent.id, memoryId);
    logger.info('[Hindsight Sync] Event synchronized to Hindsight memory.', {
      eventId: savedEvent.id,
      competitorId: savedEvent.competitorId,
      memoryId
    });
    return {
      ...savedEvent,
      hindsightMemoryId: memoryId,
      hindsightSyncedAt: new Date().toISOString(),
      hindsightSyncStatus: 'synced',
      hindsightSyncError: null,
      hindsightSyncAttempts: (savedEvent.hindsightSyncAttempts || 0) + 1
    };
  } catch (err) {
    const safeError = sanitizeSyncErrorMessage(err);
    logger.warn('[Hindsight Sync] Failed to synchronize event to Hindsight; PostgreSQL record preserved.', {
      eventId: savedEvent.id,
      competitorId: savedEvent.competitorId,
      error: safeError
    });
    await eventRepository.markHindsightSyncFailure(savedEvent.id, safeError, 'failed');
    return {
      ...savedEvent,
      hindsightSyncStatus: 'failed',
      hindsightSyncError: safeError,
      hindsightSyncAttempts: (savedEvent.hindsightSyncAttempts || 0) + 1
    };
  }
}

export const eventService = {
  getEvents: async (filters = {}) => {
    const events = await eventRepository.queryEvents(filters);
    return Array.isArray(events) ? events : [];
  },

  getEventsByCompetitor: async (competitorId) => {
    const events = await eventRepository.getByCompetitor(competitorId);
    return Array.isArray(events) ? events : [];
  },

  createEvent: async (eventData) => {
    const comp = await competitorRepository.findByIdOrSlug(eventData.competitorId);
    if (!comp) {
      const err = new Error(`Competitor '${eventData.competitorId}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    const saved = await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        ...eventData,
        competitorId: comp.id,
        competitorName: comp.name
      },
      sourceData: eventData.sourceUrl
        ? {
            url: eventData.sourceUrl,
            title: eventData.sourceTitle || eventData.title || null,
            publicationDate: eventData.publicationDate || null,
            evidenceQuality: eventData.evidenceQuality || null,
            accessStatus: eventData.evidenceQuality === 'full_page' ? 'fetched' : 'manual'
          }
        : null
    });

    return syncEventWithHindsightObservability(saved);
  },

  /**
   * Retries synchronization for PostgreSQL events whose Hindsight status is pending, failed, or unconfigured.
   */
  reconcileHindsightSync: async ({ limit = 50, competitorId = null } = {}) => {
    if (!isHindsightConfigured()) {
      return {
        configured: false,
        attempted: 0,
        synced: 0,
        failed: 0,
        skipped: true,
        message: 'HINDSIGHT_API_KEY is not configured; reconciliation skipped.'
      };
    }

    const candidates = await eventRepository.findUnsyncedForHindsight({ limit, competitorId });
    let synced = 0;
    let failed = 0;
    const failures = [];

    for (const evt of candidates) {
      const res = await syncEventWithHindsightObservability(evt);
      if (res.hindsightSyncStatus === 'synced') {
        synced += 1;
      } else {
        failed += 1;
        failures.push({
          eventId: evt.id,
          error: res.hindsightSyncError || 'Sync failed.'
        });
      }
    }

    return {
      configured: true,
      attempted: candidates.length,
      synced,
      failed,
      skipped: false,
      failures
    };
  }
};
