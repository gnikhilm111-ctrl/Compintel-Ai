/**
 * CompIntel AI - Multi-Agent Intelligence REST API Routes (Phase 4)
 */

import express from 'express';
import { intelligenceOrchestrator } from '../agents/intelligenceOrchestrator.js';
import { analysisRepository } from '../repositories/analysisRepository.js';
import { strategicRepository, ALLOWED_ALERT_STATUSES } from '../repositories/strategicRepository.js';
import { strategicGapAnalysisService } from '../services/strategicGapAnalysisService.js';
import { alertEngineService } from '../services/alertEngineService.js';
import { competitorService } from '../services/competitorService.js';
import { createRateLimiter, requireWriteAuth } from '../middleware/security.js';

const router = express.Router();

export const intelligenceRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 12,
  message: 'Multi-agent intelligence rate limit exceeded. Please wait before launching another analysis.'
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
 * POST /api/intelligence/analyze
 * Trigger coordinated multi-agent intelligence workflow for a competitor
 */
router.post('/analyze', requireWriteAuth, intelligenceRateLimiter, async (req, res) => {
  try {
    const result = await intelligenceOrchestrator.analyze(req.body);
    if (result.status === 'already_running') {
      return res.status(409).json({
        success: false,
        error: result.warnings?.[0] || 'Intelligence analysis is already running for this competitor.',
        data: result
      });
    }
    res.json({
      success: true,
      data: {
        analysisRunId: result.analysisRunId,
        status: result.status,
        agentStatuses: result.agentStatuses,
        report: result.report,
        warnings: result.warnings,
        limitations: result.limitations
      }
    });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      error: safeErrorMessage(err)
    });
  }
});

/**
 * GET /api/intelligence/competitors/:id/runs
 * List previous intelligence analysis runs for a competitor
 */
router.get('/competitors/:id/runs', async (req, res) => {
  try {
    const { id } = req.params;
    const competitor = await competitorService.getCompetitorById(id);
    if (!competitor) {
      return res.status(404).json({
        success: false,
        error: `Competitor '${id}' not found.`
      });
    }

    const runs = await analysisRepository.listAnalysisRunsByCompetitor(competitor.id);
    res.json({
      success: true,
      competitorId: competitor.id,
      count: runs.length,
      data: runs
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      error: safeErrorMessage(err)
    });
  }
});

/**
 * GET /api/intelligence/runs/:runId
 * Retrieve a specific intelligence analysis report and per-agent execution records
 */
router.get('/runs/:runId', async (req, res) => {
  try {
    const { runId } = req.params;
    const run = await analysisRepository.getAnalysisRunById(runId);
    if (!run) {
      return res.status(404).json({
        success: false,
        error: `Intelligence analysis run '${runId}' not found.`
      });
    }

    res.json({
      success: true,
      data: run
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      error: safeErrorMessage(err)
    });
  }
});

/**
 * GET /api/intelligence/dashboard
 * Single-request global strategic intelligence dashboard overview (no N+1 fetches)
 */
router.get('/dashboard', async (req, res) => {
  try {
    const overview = await strategicRepository.getGlobalDashboardOverview();
    res.json({
      success: true,
      data: overview
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      error: safeErrorMessage(err)
    });
  }
});

/**
 * GET /api/intelligence/competitors/:id/overview
 * Retrieve persisted movements, threats, opportunities, predictive signals,
 * recommendations, gap analyses, and alerts for a competitor
 */
router.get('/competitors/:id/overview', async (req, res) => {
  try {
    const { id } = req.params;
    const competitor = await competitorService.getCompetitorById(id);
    if (!competitor) {
      return res.status(404).json({
        success: false,
        error: `Competitor '${id}' not found.`
      });
    }

    const overview = await strategicRepository.listCompetitorStrategicOverview(competitor.id);
    res.json({
      success: true,
      competitorId: competitor.id,
      data: overview
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      error: safeErrorMessage(err)
    });
  }
});

/**
 * POST /api/intelligence/gap-analysis
 * Compare a subject competitor against peers across documented dimensions
 */
router.post('/gap-analysis', requireWriteAuth, intelligenceRateLimiter, async (req, res) => {
  try {
    const { subjectCompetitorId, comparedCompetitorIds } = req.body || {};
    if (!subjectCompetitorId || typeof subjectCompetitorId !== 'string') {
      return res.status(400).json({
        success: false,
        error: "Field 'subjectCompetitorId' is required."
      });
    }

    const gapResult = await strategicGapAnalysisService.compareCompetitors({
      subjectCompetitorId: subjectCompetitorId.trim(),
      comparedCompetitorIds: Array.isArray(comparedCompetitorIds) ? comparedCompetitorIds : []
    });

    res.json({
      success: true,
      data: gapResult
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      error: safeErrorMessage(err)
    });
  }
});

/**
 * GET /api/intelligence/alerts
 * List persistent early-warning alerts filtered optionally by competitorId or status
 */
router.get('/alerts', async (req, res) => {
  try {
    const { competitorId, status, limit } = req.query;
    if (status && !ALLOWED_ALERT_STATUSES.includes(String(status))) {
      return res.status(400).json({
        success: false,
        error: `Invalid status '${status}'. Allowed: ${ALLOWED_ALERT_STATUSES.join(', ')}.`
      });
    }

    let resolvedCompetitorId = null;
    if (typeof competitorId === 'string' && competitorId.trim()) {
      const matched = await competitorService.getCompetitorById(competitorId.trim());
      if (!matched) {
        return res.status(404).json({
          success: false,
          error: `Competitor '${competitorId.trim()}' not found.`
        });
      }
      resolvedCompetitorId = matched.id;
    }

    const alerts = await alertEngineService.listAlerts({
      competitorId: resolvedCompetitorId,
      status: typeof status === 'string' && status.trim() ? status.trim() : null,
      limit: limit ? Number.parseInt(String(limit), 10) : 50
    });

    res.json({
      success: true,
      count: alerts.length,
      data: alerts
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      error: safeErrorMessage(err)
    });
  }
});

/**
 * PATCH /api/intelligence/alerts/:alertId
 * Update early-warning alert lifecycle status (new | acknowledged | dismissed | resolved)
 */
router.patch('/alerts/:alertId', requireWriteAuth, async (req, res) => {
  try {
    const { alertId } = req.params;
    const { status, statusNote } = req.body || {};
    if (!status || typeof status !== 'string') {
      return res.status(400).json({
        success: false,
        error: `Field 'status' is required (${ALLOWED_ALERT_STATUSES.join(' | ')}).`
      });
    }

    const updated = await alertEngineService.transitionAlertStatus(
      alertId,
      status.trim(),
      typeof statusNote === 'string' ? statusNote.trim() : null
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        error: `Alert '${alertId}' not found.`
      });
    }

    res.json({
      success: true,
      data: updated
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      error: safeErrorMessage(err)
    });
  }
});

export default router;
