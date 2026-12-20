/**
 * CompIntel AI - Multi-Agent Structured Communication Schemas & Validators
 *
 * Enforces strict schema validation, immutable cross-agent outputs,
 * evidence-ID provenance checking, and untrusted input sanitization.
 */

import { isValidHttpUrl, isValidIsoDate, sanitizeUntrustedText } from '../utils/validation.js';

export const ALLOWED_ANALYSIS_SCOPES = ['full', 'evidence_only', 'market_and_strategy', 'quick'];
export const ALLOWED_AGENT_STATUSES = ['completed', 'reused', 'partial', 'skipped', 'failed', 'timed_out'];
export const EVIDENCE_RATINGS = ['Strong', 'Moderate', 'Weak', 'Conflicting', 'Unverified'];
export const EVIDENCE_RUBRIC = {
  Strong: 'Directly supported by accessible full-page primary/verified source material with consistent dates and facts.',
  Moderate: 'Supported by accessible or corroborated indirect evidence, or manual record backed by a valid source URL.',
  Weak: 'Supported solely by search snippets (snippet_only) or incomplete fragments where full page content was not fetched.',
  Conflicting: 'Two or more persisted sources or events present contradictory dates, figures, or factual claims.',
  Unverified: 'Lacks an accessible/valid source URL, supporting excerpt, or corroborating persisted evidence.'
};

export function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

function cleanStr(val, maxLen = 500) {
  if (typeof val !== 'string') return '';
  return sanitizeUntrustedText(val.trim(), maxLen);
}

function cleanStrArray(arr, maxItems = 25, maxLen = 300) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr.slice(0, maxItems)) {
    const cleaned = cleanStr(String(item ?? ''), maxLen);
    if (cleaned) out.push(cleaned);
  }
  return Array.from(new Set(out));
}

function filterValidEventIds(ids, validEventIdSet) {
  if (!Array.isArray(ids)) return [];
  const out = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (!validEventIdSet || validEventIdSet.has(trimmed)) {
      out.push(trimmed);
    }
  }
  return Array.from(new Set(out));
}

function filterValidSourceIds(ids, validSourceIdSet) {
  if (!Array.isArray(ids)) return [];
  const out = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (!validSourceIdSet || validSourceIdSet.has(trimmed)) {
      out.push(trimmed);
    }
  }
  return Array.from(new Set(out));
}

/**
 * Validates incoming IntelligenceAnalysisRequest payloads.
 */
export function validateIntelligenceAnalysisRequest(payload = {}, validCompetitorIds = null) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Request body must be a JSON object.'], data: null };
  }

  const rawCompId = typeof payload.competitorId === 'string' ? payload.competitorId.trim() : '';
  if (!rawCompId) {
    errors.push('competitorId is required.');
  } else if (!/^[a-z0-9-]+$/i.test(rawCompId) || rawCompId.length > 64) {
    errors.push('competitorId must be an alphanumeric/hyphen identifier up to 64 characters.');
  } else if (Array.isArray(validCompetitorIds) && !validCompetitorIds.includes(rawCompId.toLowerCase())) {
    errors.push(`Unknown competitorId '${rawCompId}'.`);
  }

  const rawObj = typeof payload.analysisObjective === 'string'
    ? payload.analysisObjective.trim()
    : (typeof payload.objective === 'string' ? payload.objective.trim() : '');
  const analysisObjective = sanitizeUntrustedText(rawObj, 1000);
  if (!analysisObjective || analysisObjective.length < 3) {
    errors.push('analysisObjective is required and must be at least 3 characters.');
  }

  let analysisScope = 'full';
  if (payload.analysisScope !== undefined && payload.analysisScope !== null && String(payload.analysisScope).trim() !== '') {
    const scopeLower = String(payload.analysisScope).trim().toLowerCase();
    if (!ALLOWED_ANALYSIS_SCOPES.includes(scopeLower)) {
      errors.push(`analysisScope must be one of: ${ALLOWED_ANALYSIS_SCOPES.join(', ')}.`);
    } else {
      analysisScope = scopeLower;
    }
  }

  const forceFreshResearch = Boolean(payload.forceFreshResearch === true);

  const researchTopic = (typeof payload.researchTopic === 'string' && payload.researchTopic.trim())
    ? sanitizeUntrustedText(payload.researchTopic.trim(), 300)
    : '';
  if (payload.researchTopic !== undefined && payload.researchTopic !== null && typeof payload.researchTopic !== 'string') {
    errors.push('researchTopic must be a string.');
  } else if (typeof payload.researchTopic === 'string' && payload.researchTopic.trim().length > 300) {
    errors.push('researchTopic must be at most 300 characters.');
  }

  let comparedCompetitorIds = [];
  if (payload.comparedCompetitorIds !== undefined && payload.comparedCompetitorIds !== null) {
    if (!Array.isArray(payload.comparedCompetitorIds)) {
      errors.push('comparedCompetitorIds must be an array of competitor IDs.');
    } else {
      comparedCompetitorIds = payload.comparedCompetitorIds
        .filter((x) => typeof x === 'string' && /^[a-z0-9-]+$/i.test(x.trim()))
        .map((x) => x.trim().toLowerCase())
        .slice(0, 5);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, data: null };
  }

  return {
    valid: true,
    errors: [],
    data: {
      competitorId: rawCompId,
      analysisObjective,
      analysisScope,
      forceFreshResearch,
      researchTopic,
      comparedCompetitorIds
    }
  };
}

/**
 * Validates and freezes a single ResearchFinding record.
 */
export function validateResearchFinding(raw) {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, reason: 'Finding must be an object.' };
  }
  const eventId = cleanStr(raw.id || raw.eventId, 100);
  const title = cleanStr(raw.title, 250);
  if (!eventId || !title) {
    return { valid: false, reason: 'Finding requires eventId and title.' };
  }
  const sourceUrl = isValidHttpUrl(raw.sourceUrl || raw.source) ? String(raw.sourceUrl || raw.source).trim() : null;
  const eventDate = isValidIsoDate(raw.eventDate) ? raw.eventDate : null;
  const publicationDate = isValidIsoDate(raw.publicationDate) ? raw.publicationDate : null;

  return {
    valid: true,
    data: deepFreeze({
      eventId,
      sourceId: cleanStr(raw.sourceId || '', 100) || null,
      sourceUrl,
      sourceTitle: cleanStr(raw.sourceTitle || '', 300) || null,
      title,
      category: cleanStr(raw.category || 'General', 50),
      description: cleanStr(raw.description || raw.summary || '', 2000),
      eventDate,
      publicationDate,
      dateType: eventDate ? 'event_date' : (publicationDate ? 'publication_date' : 'unspecified'),
      evidenceQuality: raw.evidenceQuality || (sourceUrl ? 'snippet_only' : 'unverified'),
      robotsPolicyStatus: cleanStr(raw.robotsPolicyStatus || '', 50) || null,
      evidenceExcerpt: cleanStr(raw.evidenceExcerpt || '', 800) || null
    })
  };
}

/**
 * Validates EvidenceAssessment output from EvidenceAnalystAgent.
 */
export function validateEvidenceAssessmentOutput(raw, { validEventIdSet, validSourceIdSet } = {}) {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, reason: 'EvidenceAssessment payload must be an object.' };
  }
  if (!Array.isArray(raw.assessments)) {
    return { valid: false, reason: 'EvidenceAssessment requires an assessments array.' };
  }

  const assessments = [];
  for (const item of raw.assessments) {
    if (!item || typeof item !== 'object') continue;
    const eventId = cleanStr(item.eventId, 100);
    if (!eventId || (validEventIdSet && !validEventIdSet.has(eventId))) continue;
    const rating = EVIDENCE_RATINGS.includes(item.rating) ? item.rating : 'Unverified';
    const sourceId = item.sourceId && (!validSourceIdSet || validSourceIdSet.has(String(item.sourceId)))
      ? String(item.sourceId)
      : null;

    assessments.push({
      eventId,
      sourceId,
      sourceUrl: isValidHttpUrl(item.sourceUrl) ? String(item.sourceUrl).trim() : null,
      title: cleanStr(item.title, 250),
      rating,
      ratingRationale: cleanStr(item.ratingRationale, 600),
      verifiedFacts: cleanStrArray(item.verifiedFacts, 10, 400),
      unsupportedClaims: cleanStrArray(item.unsupportedClaims, 10, 400),
      conflictingEventIds: filterValidEventIds(item.conflictingEventIds, validEventIdSet),
      duplicateOfEventId: item.duplicateOfEventId && (!validEventIdSet || validEventIdSet.has(String(item.duplicateOfEventId)))
        ? String(item.duplicateOfEventId)
        : null,
      provenanceNote: cleanStr(item.provenanceNote, 300),
      eventDate: isValidIsoDate(item.eventDate) ? item.eventDate : null,
      publicationDate: isValidIsoDate(item.publicationDate) ? item.publicationDate : null
    });
  }

  const contradictions = Array.isArray(raw.contradictions)
    ? raw.contradictions
        .filter((c) => c && typeof c === 'object')
        .map((c) => ({
          claim: cleanStr(c.claim, 300),
          eventIds: filterValidEventIds(c.eventIds, validEventIdSet),
          summary: cleanStr(c.summary, 600)
        }))
        .filter((c) => c.eventIds.length >= 2)
    : [];

  const duplicatesDetected = Array.isArray(raw.duplicatesDetected)
    ? raw.duplicatesDetected
        .filter((d) => d && typeof d === 'object')
        .map((d) => ({
          duplicateEventId: cleanStr(d.duplicateEventId, 100),
          canonicalEventId: cleanStr(d.canonicalEventId, 100),
          reason: cleanStr(d.reason, 300)
        }))
        .filter((d) => d.duplicateEventId && d.canonicalEventId)
    : [];

  const countsByRating = {
    Strong: 0,
    Moderate: 0,
    Weak: 0,
    Conflicting: 0,
    Unverified: 0
  };
  for (const a of assessments) {
    countsByRating[a.rating] = (countsByRating[a.rating] || 0) + 1;
  }

  return {
    valid: true,
    data: deepFreeze({
      rubric: EVIDENCE_RUBRIC,
      totalExamined: assessments.length,
      countsByRating,
      assessments,
      contradictions,
      duplicatesDetected,
      unverifiedFlags: cleanStrArray(raw.unverifiedFlags, 20, 400)
    })
  };
}

/**
 * Validates MarketTrend items and MarketIntelligenceAgent structured output.
 */
export function validateMarketIntelligenceOutput(raw, { validEventIdSet, validSourceIdSet } = {}) {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, reason: 'MarketIntelligence output must be an object.' };
  }

  const allowedTrendTypes = ['product', 'pricing', 'partnership', 'expansion', 'technology', 'positioning', 'hiring', 'general'];
  const trends = [];
  if (Array.isArray(raw.trends)) {
    raw.trends.slice(0, 12).forEach((t, idx) => {
      if (!t || typeof t !== 'object') return;
      const title = cleanStr(t.title, 200);
      const description = cleanStr(t.description, 1000);
      if (!title || !description) return;
      const supportingEventIds = filterValidEventIds(t.supportingEventIds, validEventIdSet);
      // Every factual trend must link to at least one verified persisted event when events exist
      if (validEventIdSet && validEventIdSet.size > 0 && supportingEventIds.length === 0) return;

      trends.push({
        id: cleanStr(t.id || `trend-${idx + 1}`, 64),
        title,
        patternType: allowedTrendTypes.includes(String(t.patternType).toLowerCase())
          ? String(t.patternType).toLowerCase()
          : 'general',
        observationStatus: t.observationStatus === 'speculative_interpretation'
          ? 'speculative_interpretation'
          : 'observed_trend',
        description,
        supportingEventIds,
        supportingSourceIds: filterValidSourceIds(t.supportingSourceIds, validSourceIdSet),
        historicalComparison: cleanStr(t.historicalComparison || '', 600),
        timeframe: cleanStr(t.timeframe || '', 120) || null
      });
    });
  }

  const opportunities = [];
  if (Array.isArray(raw.opportunities)) {
    raw.opportunities.slice(0, 10).forEach((o, idx) => {
      if (!o || typeof o !== 'object') return;
      const title = cleanStr(o.title, 200);
      const rationale = cleanStr(o.rationale || o.description, 800);
      if (!title || !rationale) return;
      const supportingEventIds = filterValidEventIds(o.supportingEventIds, validEventIdSet);
      if (validEventIdSet && validEventIdSet.size > 0 && supportingEventIds.length === 0) return;
      opportunities.push({
        id: cleanStr(o.id || `opp-${idx + 1}`, 64),
        title,
        description: cleanStr(o.description || rationale, 800),
        rationale,
        category: cleanStr(o.category || 'Market gap', 80),
        classification: o.classification === 'observed_gap' ? 'observed_gap' : 'hypothesis',
        targetSegment: cleanStr(o.targetSegment || '', 160) || null,
        potentialValue: cleanStr(o.potentialValue || '', 300) || null,
        feasibility: ['Low', 'Medium', 'High'].includes(o.feasibility) ? o.feasibility : 'Medium',
        timeframe: cleanStr(o.timeframe || '', 100) || null,
        assumptions: cleanStrArray(o.assumptions, 6, 300),
        limitations: cleanStrArray(o.limitations, 6, 300),
        nextSteps: cleanStrArray(o.nextSteps, 6, 300),
        supportingEventIds,
        supportingSourceIds: filterValidSourceIds(o.supportingSourceIds, validSourceIdSet),
        confidenceBasis: cleanStr(o.confidenceBasis || 'Derived from observed evidence.', 300)
      });
    });
  }

  const threats = [];
  if (Array.isArray(raw.threats)) {
    raw.threats.slice(0, 10).forEach((th, idx) => {
      if (!th || typeof th !== 'object') return;
      const title = cleanStr(th.title, 200);
      const rationale = cleanStr(th.rationale || th.explanation || th.description, 800);
      if (!title || !rationale) return;
      const supportingEventIds = filterValidEventIds(th.supportingEventIds, validEventIdSet);
      if (validEventIdSet && validEventIdSet.size > 0 && supportingEventIds.length === 0) return;
      const sevUpper = String(th.severity || 'MEDIUM').toUpperCase();
      threats.push({
        id: cleanStr(th.id || `threat-${idx + 1}`, 64),
        title,
        description: cleanStr(th.description || rationale, 800),
        affectedTarget: cleanStr(th.affectedTarget || 'Primary Product Line', 160),
        category: cleanStr(th.category || 'Competitive Threat', 80),
        signalClassification: ['observed_threat', 'emerging_signal', 'speculative_risk'].includes(th.signalClassification)
          ? th.signalClassification
          : 'observed_threat',
        likelihood: ['Low', 'Medium', 'High'].includes(th.likelihood) ? th.likelihood : 'Medium',
        potentialImpact: ['Low', 'Medium', 'High', 'Critical'].includes(th.potentialImpact) ? th.potentialImpact : 'Medium',
        urgency: ['Low', 'Medium', 'High', 'Immediate'].includes(th.urgency) ? th.urgency : 'Medium',
        severity: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(sevUpper) ? sevUpper : 'MEDIUM',
        confidenceLabel: cleanStr(th.confidenceLabel || 'Qualitative assessment only', 120),
        explanation: cleanStr(th.explanation || rationale, 800),
        rationale,
        monitoringActions: cleanStrArray(th.monitoringActions, 6, 300),
        responseOptions: cleanStrArray(th.responseOptions, 6, 300),
        supportingEventIds,
        supportingSourceIds: filterValidSourceIds(th.supportingSourceIds, validSourceIdSet)
      });
    });
  }

  const movements = [];
  if (Array.isArray(raw.movements)) {
    raw.movements.slice(0, 15).forEach((mv, idx) => {
      if (!mv || typeof mv !== 'object') return;
      const description = cleanStr(mv.description, 800);
      const newState = cleanStr(mv.newState || mv.description, 300);
      const whyItMatters = cleanStr(mv.whyItMatters || mv.strategicSignificance || description, 800);
      if (!description || !newState) return;
      const supportingEventIds = filterValidEventIds(mv.supportingEventIds, validEventIdSet);
      if (validEventIdSet && validEventIdSet.size > 0 && supportingEventIds.length === 0) return;

      movements.push({
        id: cleanStr(mv.id || `move-${idx + 1}`, 64),
        category: cleanStr(mv.category || 'General', 80),
        description,
        previousState: cleanStr(mv.previousState || '', 300) || null,
        newState,
        occurrenceDate: isValidIsoDate(mv.occurrenceDate) ? mv.occurrenceDate : null,
        isNewlyDiscoveredOnly: Boolean(mv.isNewlyDiscoveredOnly),
        strategicSignificance: ['High', 'Medium', 'Low'].includes(mv.strategicSignificance) ? mv.strategicSignificance : 'Medium',
        whyItMatters,
        supportingEventIds,
        supportingSourceIds: filterValidSourceIds(mv.supportingSourceIds, validSourceIdSet)
      });
    });
  }

  const allowedSignalStrengths = ['Early signal', 'Emerging pattern', 'Strong recurring pattern', 'Insufficient evidence'];
  const predictiveSignals = [];
  if (Array.isArray(raw.predictiveSignals)) {
    raw.predictiveSignals.slice(0, 8).forEach((sig, idx) => {
      if (!sig || typeof sig !== 'object') return;
      const title = cleanStr(sig.title || sig.observedPattern, 200);
      const observedPattern = cleanStr(sig.observedPattern || sig.description, 600);
      const futureImplication = cleanStr(sig.futureImplication || 'Requires continued monitoring.', 600);
      if (!title || !observedPattern) return;

      const strength = allowedSignalStrengths.includes(sig.signalStrength) ? sig.signalStrength : 'Early signal';
      const supportingEventIds = filterValidEventIds(sig.supportingEventIds, validEventIdSet);
      if (strength !== 'Insufficient evidence' && validEventIdSet && validEventIdSet.size > 0 && supportingEventIds.length === 0) {
        return;
      }

      predictiveSignals.push({
        id: cleanStr(sig.id || `signal-${idx + 1}`, 64),
        title,
        description: cleanStr(sig.description || observedPattern, 800),
        signalStrength: strength,
        observedPattern,
        futureImplication,
        timeHorizon: cleanStr(sig.timeHorizon || '', 120) || null,
        confidenceLevel: ['Low', 'Medium', 'Insufficient'].includes(sig.confidenceLevel)
          ? sig.confidenceLevel
          : (strength === 'Insufficient evidence' ? 'Insufficient' : 'Low'),
        alternativeExplanations: cleanStrArray(sig.alternativeExplanations, 5, 300),
        assumptions: cleanStrArray(sig.assumptions, 5, 300),
        monitoringActions: cleanStrArray(sig.monitoringActions, 5, 300),
        supportingEventIds,
        supportingSourceIds: filterValidSourceIds(sig.supportingSourceIds, validSourceIdSet)
      });
    });
  }

  return {
    valid: true,
    data: deepFreeze({
      trends,
      movements,
      opportunities,
      threats,
      predictiveSignals,
      strategicFocusShifts: cleanStrArray(raw.strategicFocusShifts, 10, 300),
      limitations: cleanStrArray(raw.limitations, 15, 400)
    })
  };
}

/**
 * Validates StrategyAgent output (strengths, weaknesses, StrategicRecommendation[] with provenance).
 */
export function validateStrategyOutput(raw, { validEventIdSet, validSourceIdSet } = {}) {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, reason: 'StrategyAgent output must be an object.' };
  }

  const recommendations = [];
  let droppedUnbackedRecommendations = 0;

  if (Array.isArray(raw.recommendations)) {
    raw.recommendations.slice(0, 10).forEach((rec, idx) => {
      if (!rec || typeof rec !== 'object') return;
      const title = cleanStr(rec.title, 200);
      const action = cleanStr(rec.action, 800);
      const rationale = cleanStr(rec.rationale || rec.relevance, 800);
      if (!title || !action || !rationale) return;

      const supportingEventIds = filterValidEventIds(rec.supportingEventIds, validEventIdSet);
      if (validEventIdSet && validEventIdSet.size > 0 && supportingEventIds.length === 0) {
        droppedUnbackedRecommendations += 1;
        return;
      }

      const prioUpper = String(rec.priority || 'MEDIUM').toUpperCase();
      recommendations.push({
        id: cleanStr(rec.id || `rec-${idx + 1}`, 64),
        title,
        category: cleanStr(rec.category || 'Competitive differentiation', 80),
        businessObjective: cleanStr(rec.businessObjective || rec.relevance || rationale, 400),
        description: cleanStr(rec.description || action, 800),
        action,
        rationale,
        relevance: cleanStr(rec.relevance || rationale, 600),
        expectedBenefit: cleanStr(rec.expectedBenefit || '', 400) || null,
        potentialRisks: cleanStrArray(rec.potentialRisks, 5, 300),
        complexity: ['Low', 'Medium', 'High'].includes(rec.complexity) ? rec.complexity : 'Medium',
        priority: ['HIGH', 'MEDIUM', 'LOW'].includes(prioUpper) ? prioUpper : 'MEDIUM',
        nextSteps: cleanStrArray(rec.nextSteps, 6, 300),
        successIndicators: cleanStrArray(rec.successIndicators, 5, 300),
        relatedThreatTitles: cleanStrArray(rec.relatedThreatTitles, 5, 200),
        relatedOpportunityTitles: cleanStrArray(rec.relatedOpportunityTitles, 5, 200),
        supportingEventIds,
        supportingSourceIds: filterValidSourceIds(rec.supportingSourceIds, validSourceIdSet),
        assumptions: cleanStrArray(rec.assumptions, 6, 300),
        limitations: cleanStrArray(rec.limitations, 6, 300)
      });
    });
  }

  const limitations = cleanStrArray(raw.limitations, 15, 400);
  if (droppedUnbackedRecommendations > 0) {
    limitations.push(
      `${droppedUnbackedRecommendations} recommendation(s) were rejected because they lacked valid supporting persisted event IDs.`
    );
  }

  const validateEvidenceBackedPoints = (arr) => {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const item of arr.slice(0, 10)) {
      if (typeof item === 'string') {
        const text = cleanStr(item, 400);
        if (text && (!validEventIdSet || validEventIdSet.size === 0)) {
          out.push({ point: text, supportingEventIds: [] });
        }
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const point = cleanStr(item.point || item.title || item.description, 400);
      const supportingEventIds = filterValidEventIds(item.supportingEventIds, validEventIdSet);
      if (!point) continue;
      if (validEventIdSet && validEventIdSet.size > 0 && supportingEventIds.length === 0) continue;
      out.push({ point, supportingEventIds });
    }
    return out;
  };

  return {
    valid: true,
    data: deepFreeze({
      strengths: validateEvidenceBackedPoints(raw.strengths),
      weaknesses: validateEvidenceBackedPoints(raw.weaknesses),
      recommendations,
      assumptions: cleanStrArray(raw.assumptions, 12, 350),
      limitations
    })
  };
}

/**
 * Wraps and validates an AgentExecutionResult envelope, freezing validated output
 * so downstream agents cannot alter upstream agent results.
 */
export function buildAgentExecutionResult({
  agentName,
  status,
  competitorId,
  analysisRunId,
  researchRunId = null,
  durationMs = 0,
  attemptCount = 1,
  fallbackUsed = false,
  executionMode = null,
  reusedEvidence = null,
  freshResearchAttempted = null,
  freshResearchSucceeded = null,
  supportingEventIds = [],
  supportingSourceIds = [],
  evidenceReferences = [],
  limitations = [],
  warnings = [],
  error = null,
  output = null,
  providerDiagnostics = null
}) {
  const safeStatus = ALLOWED_AGENT_STATUSES.includes(status) ? status : 'failed';
  const normalizedAttemptCount = Number.isFinite(Number(attemptCount)) && Number(attemptCount) >= 1
    ? Math.round(Number(attemptCount))
    : 1;
  return deepFreeze({
    agentName: cleanStr(agentName, 80),
    status: safeStatus,
    competitorId: cleanStr(competitorId, 64),
    analysisRunId: cleanStr(analysisRunId, 100),
    researchRunId: researchRunId ? cleanStr(researchRunId, 100) : null,
    durationMs: Number.isFinite(Number(durationMs)) && Number(durationMs) >= 0 ? Math.round(Number(durationMs)) : 0,
    attemptCount: normalizedAttemptCount,
    retryCount: Math.max(0, normalizedAttemptCount - 1),
    retried: normalizedAttemptCount > 1,
    fallbackUsed: Boolean(fallbackUsed),
    ...(executionMode ? { executionMode: cleanStr(executionMode, 60) } : {}),
    ...(reusedEvidence ? { reusedEvidence } : {}),
    ...(typeof freshResearchAttempted === 'boolean' ? { freshResearchAttempted } : {}),
    ...(typeof freshResearchSucceeded === 'boolean' ? { freshResearchSucceeded } : {}),
    supportingEventIds: Array.from(new Set(supportingEventIds.filter(Boolean))),
    supportingSourceIds: Array.from(new Set(supportingSourceIds.filter(Boolean))),
    evidenceReferences: Array.isArray(evidenceReferences) ? evidenceReferences : [],
    limitations: cleanStrArray(limitations, 25, 400),
    warnings: cleanStrArray(warnings, 25, 400),
    error: error ? cleanStr(error, 400) : null,
    ...(providerDiagnostics ? { providerDiagnostics } : {}),
    generatedAt: new Date().toISOString(),
    output
  });
}

/**
 * Validates the final IntelligenceReport combined by IntelligenceOrchestratorAgent.
 */
export function validateIntelligenceReport(report) {
  if (!report || typeof report !== 'object') {
    return { valid: false, errors: ['Final report must be an object.'], data: null };
  }

  const errors = [];
  if (!report.analysisRunId) errors.push('analysisRunId is required.');
  if (!report.competitorId) errors.push('competitorId is required.');
  if (!report.analysisObjective) errors.push('analysisObjective is required.');
  if (!Array.isArray(report.verifiedObservations)) errors.push('verifiedObservations must be an array.');
  if (!Array.isArray(report.evidenceBasedInterpretations)) errors.push('evidenceBasedInterpretations must be an array.');
  if (!Array.isArray(report.opportunities)) errors.push('opportunities must be an array.');
  if (!Array.isArray(report.threats)) errors.push('threats must be an array.');
  if (!Array.isArray(report.strategicRecommendations)) errors.push('strategicRecommendations must be an array.');
  if (!Array.isArray(report.unknownsAndLimitations)) errors.push('unknownsAndLimitations must be an array.');

  if (errors.length > 0) {
    return { valid: false, errors, data: null };
  }

  return {
    valid: true,
    errors: [],
    data: deepFreeze(report)
  };
}
