/**
 * CompIntel AI - Deep Strategy Analysis & Stats Routes
 */

import express from 'express';
import { runCompetitiveAnalysis } from '../agents/competitiveIntelligenceAgent.ts';
import { competitorService } from '../services/competitorService.js';
import { sanitizeUntrustedText } from '../utils/validation.js';
import { createRateLimiter, requireWriteAuth } from '../middleware/security.js';

const router = express.Router();

export const aiAnalysisRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 20,
  message: 'AI analysis rate limit exceeded. Please wait before submitting another request.'
});

/**
 * GET /api/stats
 * Dashboard summary statistics
 */
export const handleGetStats = async (req, res) => {
  try {
    const stats = await competitorService.getDashboardStats();
    res.json({
      success: true,
      data: stats
    });
  } catch (err) {
    const msg = process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message;
    res.status(err.statusCode || 500).json({ success: false, error: msg });
  }
};

router.get('/stats', handleGetStats);

/**
 * POST /api/analysis/strategy & POST /api/analysis/competitive
 * Trigger CompetitiveIntelligenceAgent evidence-based analysis report
 */
const handleAnalysis = async (req, res) => {
  try {
    const { query, question, competitorId } = req.body || {};
    const userQuery = question || query;

    if (!userQuery || typeof userQuery !== 'string' || !userQuery.trim()) {
      return res.status(400).json({
        success: false,
        error: "Field 'question' or 'query' is required and must be a non-empty string."
      });
    }

    if (userQuery.trim().length > 2000) {
      return res.status(400).json({
        success: false,
        error: "Field 'question'/'query' must be at most 2000 characters."
      });
    }

    let validCompetitorId;
    if (competitorId !== undefined && competitorId !== null && String(competitorId).trim() !== '') {
      const normalizedComp = String(competitorId).trim().toLowerCase();
      const validIds = await competitorService.getValidCompetitorIds();
      if (!validIds.includes(normalizedComp)) {
        return res.status(404).json({
          success: false,
          error: `Unknown competitorId '${competitorId}'.`
        });
      }
      validCompetitorId = normalizedComp;
    }

    const cleanQuery = sanitizeUntrustedText(userQuery, 2000);
    const report = await runCompetitiveAnalysis(cleanQuery, validCompetitorId);

    res.json({
      success: true,
      data: {
        analysis: report.answer,
        answer: report.answer,
        memoriesUsed: report.memoriesUsed,
        detectedPatterns: report.detectedPatterns,
        timelineEvents: report.timelineEvents,
        meta: report.meta
      }
    });
  } catch (err) {
    const msg = process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message;
    res.status(err.statusCode || 500).json({ success: false, error: msg });
  }
};

router.post('/strategy', requireWriteAuth, aiAnalysisRateLimiter, handleAnalysis);
router.post('/competitive', requireWriteAuth, aiAnalysisRateLimiter, handleAnalysis);

export default router;
