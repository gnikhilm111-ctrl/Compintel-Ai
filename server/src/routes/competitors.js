/**
 * CompIntel AI - Competitors REST API Routes
 */

import express from 'express';
import { competitorService } from '../services/competitorService.js';
import { eventService } from '../services/eventService.js';
import { liveResearchService } from '../services/liveResearchService.js';
import { researchRepository } from '../repositories/researchRepository.js';
import { validateCompetitorPayload } from '../utils/validation.js';
import { createRateLimiter, requireWriteAuth } from '../middleware/security.js';

const router = express.Router();

const researchRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 10,
  message: 'Live research rate limit exceeded. Please wait before running another research scan.'
});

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
 * GET /api/competitors
 * Returns list of all tracked competitors with summary memory statistics
 */
router.get('/', async (req, res) => {
  try {
    const list = await competitorService.getAllCompetitors();
    res.json({
      success: true,
      count: list.length,
      data: list
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
});

/**
 * POST /api/competitors
 * Create a new persistent competitor in PostgreSQL
 */
router.post('/', requireWriteAuth, async (req, res) => {
  try {
    const validation = validateCompetitorPayload(req.body, { isUpdate: false });
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        error: validation.errors.join(' ')
      });
    }

    const created = await competitorService.createCompetitor(validation.data);
    res.status(201).json({
      success: true,
      message: 'Competitor created successfully.',
      data: created
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
});

/**
 * GET /api/competitors/:id
 * Returns detailed profile, trajectory analysis, and memory count for a specific competitor
 */
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const competitor = await competitorService.getCompetitorById(id);

    if (!competitor) {
      return res.status(404).json({
        success: false,
        error: `Competitor with ID or slug '${id}' not found.`
      });
    }

    res.json({
      success: true,
      data: competitor
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
});

/**
 * GET /api/competitors/:id/events
 * Returns Hindsight memory event stream for a specific competitor
 */
router.get('/:id/events', async (req, res) => {
  try {
    const { id } = req.params;
    const competitor = await competitorService.getCompetitorById(id);

    if (!competitor) {
      return res.status(404).json({
        success: false,
        error: `Competitor with ID or slug '${id}' not found.`
      });
    }

    const events = await eventService.getEventsByCompetitor(competitor.id);

    res.json({
      success: true,
      competitorId: competitor.id,
      count: events.length,
      data: events
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
});

async function handleUpdateCompetitor(req, res) {
  try {
    const { id } = req.params;
    const validation = validateCompetitorPayload(req.body, { isUpdate: true });
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        error: validation.errors.join(' ')
      });
    }

    if (Object.keys(validation.data).length === 0) {
      return res.status(400).json({
        success: false,
        error: 'At least one updatable field is required.'
      });
    }

    const updated = await competitorService.updateCompetitor(id, validation.data);
    if (!updated) {
      return res.status(404).json({
        success: false,
        error: `Competitor '${id}' not found.`
      });
    }

    res.json({
      success: true,
      message: 'Competitor updated successfully.',
      data: updated
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
}

/**
 * PUT / PATCH /api/competitors/:id
 * Update an existing persistent competitor
 */
router.put('/:id', requireWriteAuth, handleUpdateCompetitor);
router.patch('/:id', requireWriteAuth, handleUpdateCompetitor);

/**
 * DELETE /api/competitors/:id
 * Delete a competitor and cascade-remove its research runs, sources, and events
 */
router.delete('/:id', requireWriteAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await competitorService.deleteCompetitor(id);
    if (!deleted) {
      return res.status(404).json({
        success: false,
        error: `Competitor '${id}' not found.`
      });
    }

    res.json({
      success: true,
      message: `Competitor '${deleted.name}' deleted.`,
      data: deleted
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
});

/**
 * GET /api/competitors/:id/research-runs
 * Retrieve persisted research execution history and telemetry for a competitor
 */
router.get('/:id/research-runs', async (req, res) => {
  try {
    const { id } = req.params;
    const competitor = await competitorService.getCompetitorById(id);
    if (!competitor) {
      return res.status(404).json({
        success: false,
        error: `Competitor '${id}' not found.`
      });
    }

    const runs = await researchRepository.listRunsByCompetitor(competitor.id);
    res.json({
      success: true,
      competitorId: competitor.id,
      count: runs.length,
      data: runs
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: safeErrorMessage(err) });
  }
});

/**
 * POST /api/competitors/:id/research
 * Execute Live Competitor Research Workflow & Index New Signals into Hindsight Memory
 */
router.post('/:id/research', requireWriteAuth, researchRateLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    const rawTopic = req.body?.topic;

    if (rawTopic !== undefined && rawTopic !== null && typeof rawTopic !== 'string') {
      return res.status(400).json({
        success: false,
        error: "Field 'topic' must be a string."
      });
    }

    if (typeof rawTopic === 'string' && rawTopic.trim().length > 300) {
      return res.status(400).json({
        success: false,
        error: "Field 'topic' must be at most 300 characters."
      });
    }

    const researchResult = await liveResearchService.researchCompetitor({
      competitorId: id,
      topic: rawTopic || ''
    });

    if (researchResult.status === 'already_running') {
      return res.status(409).json({
        success: false,
        error: researchResult.message,
        data: researchResult
      });
    }

    if (researchResult.status === 'rate_limited') {
      return res.status(429).json({
        success: false,
        error: researchResult.message,
        data: researchResult
      });
    }

    if (researchResult.status === 'provider_error' || researchResult.status === 'timeout') {
      return res.status(502).json({
        success: false,
        error: researchResult.message,
        data: researchResult
      });
    }

    res.json({
      success: true,
      message: researchResult.message || 'Live research workflow executed.',
      data: researchResult
    });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    res.status(statusCode).json({ success: false, error: safeErrorMessage(err) });
  }
});

export default router;
