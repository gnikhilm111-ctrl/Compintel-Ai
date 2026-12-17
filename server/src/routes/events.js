/**
 * CompIntel AI - Events REST API Routes
 */

import express from 'express';
import { eventService } from '../services/eventService.js';
import { competitorService } from '../services/competitorService.js';
import { validateEventPayload, normalizeCategory } from '../utils/validation.js';
import { requireWriteAuth } from '../middleware/security.js';

const router = express.Router();

function safeErrorMessage(err) {
  if (err?.statusCode === 503) {
    return err.message || 'Database service is currently unavailable.';
  }
  if (process.env.NODE_ENV === 'production') {
    return err.statusCode && err.statusCode < 500 ? err.message : 'Internal server error';
  }
  return err.message || 'Internal server error';
}

/**
 * GET /api/events
 * Query memory events with optional filters (query, competitorId, category, limit)
 */
router.get('/', async (req, res) => {
  try {
    const { query, competitorId, category, limit } = req.query;

    let parsedLimit = 50;
    if (limit !== undefined && limit !== '') {
      const n = Number.parseInt(String(limit), 10);
      if (!Number.isFinite(n) || n <= 0) {
        return res.status(400).json({
          success: false,
          error: "Query parameter 'limit' must be a positive integer."
        });
      }
      parsedLimit = Math.min(n, 200);
    }

    let normalizedCat = null;
    if (typeof category === 'string' && category.trim()) {
      normalizedCat = normalizeCategory(category);
      if (!normalizedCat) {
        return res.status(400).json({
          success: false,
          error: `Unsupported event category '${category}'.`
        });
      }
    }

    const events = await eventService.getEvents({
      query: typeof query === 'string' ? query.trim().slice(0, 300) : '',
      competitorId: typeof competitorId === 'string' && competitorId.trim() ? competitorId.trim().toLowerCase() : null,
      category: normalizedCat,
      limit: parsedLimit
    });

    res.json({
      success: true,
      count: events.length,
      data: events
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
});

/**
 * POST /api/events
 * Index a new competitor event into long-term Hindsight memory (or local session store if unconfigured)
 */
router.post('/', requireWriteAuth, async (req, res) => {
  try {
    const validIds = await competitorService.getValidCompetitorIds();
    const validation = validateEventPayload(req.body, validIds);

    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        error: validation.errors.join(' '),
        errors: validation.errors
      });
    }

    const createdEvent = await eventService.createEvent(validation.data);

    res.status(201).json({
      success: true,
      message: createdEvent.hindsightSyncStatus === 'synced'
        ? 'Event stored in PostgreSQL and synchronized to Hindsight memory.'
        : 'Event stored durably in PostgreSQL (Hindsight sync pending/unavailable).',
      data: createdEvent
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
});

/**
 * POST /api/events/reconcile-hindsight
 * Retry Hindsight synchronization for PostgreSQL events with pending/failed sync state
 */
router.post('/reconcile-hindsight', requireWriteAuth, async (req, res) => {
  try {
    const rawLimit = req.body?.limit;
    const limit = Number.isFinite(Number(rawLimit)) && Number(rawLimit) > 0
      ? Math.min(Number(rawLimit), 200)
      : 50;
    let competitorId = null;
    if (typeof req.body?.competitorId === 'string' && req.body.competitorId.trim()) {
      const matched = await competitorService.getCompetitorById(req.body.competitorId.trim());
      if (!matched) {
        return res.status(404).json({
          success: false,
          error: `Competitor '${req.body.competitorId.trim()}' not found.`
        });
      }
      competitorId = matched.id;
    }

    const summary = await eventService.reconcileHindsightSync({ limit, competitorId });
    res.json({
      success: true,
      data: summary
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
});

export default router;
