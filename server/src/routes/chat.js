/**
 * CompIntel AI - AI Analyst Chat REST API Route
 */

import express from 'express';
import { runCompetitiveAnalysis } from '../agents/competitiveIntelligenceAgent.ts';
import { competitorService } from '../services/competitorService.js';
import { sanitizeUntrustedText } from '../utils/validation.js';
import { createRateLimiter, requireWriteAuth } from '../middleware/security.js';

const router = express.Router();

const chatRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 20,
  message: 'AI analysis rate limit exceeded. Please wait before submitting another request.'
});

/**
 * POST /api/chat
 * Main conversational interface for AI Analyst connected to Hindsight Memory & Groq LLM
 */
router.post('/', requireWriteAuth, chatRateLimiter, async (req, res) => {
  try {
    const { message, competitorId } = req.body || {};

    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({
        success: false,
        error: "Field 'message' is required and must be a non-empty string."
      });
    }

    if (message.trim().length > 2000) {
      return res.status(400).json({
        success: false,
        error: "Field 'message' must be at most 2000 characters."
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

    const cleanMessage = sanitizeUntrustedText(message, 2000);
    const result = await runCompetitiveAnalysis(cleanMessage, validCompetitorId);

    res.json({
      success: true,
      reply: result.answer,
      memoriesUsed: result.memoriesUsed,
      detectedPatterns: result.detectedPatterns,
      timelineEvents: result.timelineEvents,
      memoryContext: result.memoriesUsed,
      provider: result.meta.provider,
      timestamp: result.meta.timestamp
    });
  } catch (err) {
    const msg = process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message;
    res.status(err.statusCode || 500).json({ success: false, error: msg });
  }
});

export default router;
