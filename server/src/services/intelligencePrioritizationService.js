/**
 * CompIntel AI - Transparent Intelligence Prioritization & Scoring Engine (Phase 5)
 *
 * Weighted transparent formula (0-100 scale):
 *   overallPriority =
 *     0.30 * evidenceStrength
 *   + 0.25 * potentialImpact
 *   + 0.20 * urgency
 *   + 0.15 * strategicRelevance
 *   + 0.10 * recency
 *
 * Rules:
 * - Missing dates or unassessed impact/urgency do NOT silently earn maximum/minimum extremes;
 *   neutral baselines are marked explicitly in `missingFactors`.
 * - Hard Evidence Ceiling: Weak/Conflicting/Unverified evidence (evidenceStrength <= 35)
 *   caps `overallPriority` at 55 and prevents CRITICAL severity alerts.
 */

export const PRIORITY_WEIGHTS = {
  evidenceStrength: 0.30,
  potentialImpact: 0.25,
  urgency: 0.20,
  strategicRelevance: 0.15,
  recency: 0.10
};

export const FORMULA_DOCUMENTATION =
  'overallPriority = round(0.30*evidenceStrength + 0.25*potentialImpact + 0.20*urgency + 0.15*strategicRelevance + 0.10*recency), capped at 55 if evidenceStrength <= 35.';

const EVIDENCE_RATING_SCORES = {
  Strong: 90,
  Moderate: 65,
  Weak: 35,
  Conflicting: 25,
  Unverified: 10
};

const QUALITY_FALLBACK_SCORES = {
  full_page: 85,
  manual: 65,
  snippet_only: 35,
  unverified: 10
};

const QUALITATIVE_LEVEL_SCORES = {
  critical: 95,
  immediate: 95,
  high: 80,
  medium: 55,
  low: 30
};

const CATEGORY_RELEVANCE_BASE = {
  Pricing: 80,
  Product: 78,
  'M&A': 82,
  Partnership: 74,
  Feature: 70,
  Strategy: 75,
  Leadership: 65,
  Hiring: 60,
  Marketing: 58,
  Messaging: 58,
  Patent: 62,
  General: 50
};

export function computeEvidenceStrength({ evidenceRating = null, evidenceQuality = null, supportingSourceIds = [] }) {
  let base = EVIDENCE_RATING_SCORES[evidenceRating]
    ?? QUALITY_FALLBACK_SCORES[evidenceQuality]
    ?? 15;
  const sourceCount = Array.isArray(supportingSourceIds) ? new Set(supportingSourceIds.filter(Boolean)).size : 0;
  const corroborationBonus = sourceCount >= 2 ? 10 : 0;
  return {
    score: Math.min(100, base + corroborationBonus),
    corroboratedByMultipleSources: sourceCount >= 2,
    basis: evidenceRating || evidenceQuality || 'unspecified'
  };
}

export function computeRecencyScore(referenceDateStr, nowMs = Date.now()) {
  if (!referenceDateStr) {
    return { score: 50, known: false, basis: 'Date unspecified (neutral 50 baseline).' };
  }
  const parsed = Date.parse(referenceDateStr);
  if (Number.isNaN(parsed)) {
    return { score: 50, known: false, basis: 'Date unparseable (neutral 50 baseline).' };
  }
  const ageDays = Math.max(0, (nowMs - parsed) / 86_400_000);
  if (ageDays <= 14) return { score: 95, known: true, basis: 'Within 14 days' };
  if (ageDays <= 30) return { score: 80, known: true, basis: 'Within 30 days' };
  if (ageDays <= 90) return { score: 60, known: true, basis: 'Within 90 days' };
  if (ageDays <= 180) return { score: 40, known: true, basis: 'Within 180 days' };
  return { score: 20, known: true, basis: 'Older than 180 days' };
}

export function computeStrategicRelevance({ category = 'General', text = '', strategicFocus = [], analysisObjective = '' }) {
  let score = CATEGORY_RELEVANCE_BASE[category] ?? 55;
  const haystack = String(text || '').toLowerCase();
  const focusTokens = [...(Array.isArray(strategicFocus) ? strategicFocus : []), analysisObjective]
    .join(' ')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);

  const uniqueMatches = new Set(focusTokens.filter((tok) => haystack.includes(tok)));
  score = Math.min(100, score + Math.min(20, uniqueMatches.size * 5));
  return {
    score,
    matchedFocusTokens: uniqueMatches.size
  };
}

export function scoreQualitativeLevel(label, defaultNeutral = 50) {
  if (!label || typeof label !== 'string') {
    return { score: defaultNeutral, assessed: false, label: 'Unknown' };
  }
  const key = label.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(QUALITATIVE_LEVEL_SCORES, key)) {
    return { score: QUALITATIVE_LEVEL_SCORES[key], assessed: true, label };
  }
  return { score: defaultNeutral, assessed: false, label: 'Unknown' };
}

/**
 * Computes separate dimension scores and an explainable weighted `overallPriority`.
 */
export function scoreIntelligenceFinding({
  evidenceRating = null,
  evidenceQuality = null,
  supportingSourceIds = [],
  referenceDate = null,
  category = 'General',
  text = '',
  strategicFocus = [],
  analysisObjective = '',
  impactLabel = null,
  urgencyLabel = null
} = {}) {
  const ev = computeEvidenceStrength({ evidenceRating, evidenceQuality, supportingSourceIds });
  const rec = computeRecencyScore(referenceDate);
  const rel = computeStrategicRelevance({ category, text, strategicFocus, analysisObjective });
  const imp = scoreQualitativeLevel(impactLabel, 50);
  const urg = scoreQualitativeLevel(urgencyLabel, 50);

  const missingFactors = [];
  if (!rec.known) missingFactors.push('recencyDate');
  if (!imp.assessed) missingFactors.push('potentialImpact');
  if (!urg.assessed) missingFactors.push('urgency');

  const rawWeighted =
    PRIORITY_WEIGHTS.evidenceStrength * ev.score +
    PRIORITY_WEIGHTS.potentialImpact * imp.score +
    PRIORITY_WEIGHTS.urgency * urg.score +
    PRIORITY_WEIGHTS.strategicRelevance * rel.score +
    PRIORITY_WEIGHTS.recency * rec.score;

  let overallPriority = Math.round(rawWeighted);
  let capApplied = null;

  if (ev.score <= 35 && overallPriority > 55) {
    overallPriority = 55;
    capApplied = 'Capped at 55 because evidenceStrength <= 35 (Weak/Conflicting/Unverified evidence).';
  }

  const tier = overallPriority >= 80
    ? 'HIGH'
    : (overallPriority >= 50 ? 'MEDIUM' : 'LOW');

  return {
    evidenceStrength: ev.score,
    strategicRelevance: rel.score,
    potentialImpact: imp.assessed ? imp.score : null,
    urgency: urg.assessed ? urg.score : null,
    recency: rec.known ? rec.score : null,
    overallPriority,
    priorityTier: tier,
    explainability: {
      formula: FORMULA_DOCUMENTATION,
      weights: PRIORITY_WEIGHTS,
      evidenceBasis: ev.basis,
      corroborated: ev.corroboratedByMultipleSources,
      recencyBasis: rec.basis,
      missingFactors,
      capApplied
    }
  };
}

/**
 * Produces a unified prioritized feed across movements, threats, opportunities, and recommendations.
 */
export function buildPrioritizedIntelligenceFeed({
  movements = [],
  threats = [],
  opportunities = [],
  recommendations = []
} = {}) {
  const items = [
    ...movements.map((m) => ({
      kind: 'movement',
      id: m.id || null,
      title: m.newState || m.description,
      category: m.category,
      priorityScore: m.priorityScore ?? m.priorityBreakdown?.overallPriority ?? 0,
      evidenceStrength: m.priorityBreakdown?.evidenceStrength ?? null,
      supportingEventIds: m.supportingEventIds || [],
      explainability: m.priorityBreakdown?.explainability || null
    })),
    ...threats.map((t) => ({
      kind: 'threat',
      id: t.id || null,
      title: t.title,
      category: t.category || 'Threat',
      severity: t.severity,
      priorityScore: t.priorityScore ?? t.priorityBreakdown?.overallPriority ?? 0,
      evidenceStrength: t.priorityBreakdown?.evidenceStrength ?? null,
      supportingEventIds: t.supportingEventIds || [],
      explainability: t.priorityBreakdown?.explainability || null
    })),
    ...opportunities.map((o) => ({
      kind: 'opportunity',
      id: o.id || null,
      title: o.title,
      category: o.category || 'Opportunity',
      priorityScore: o.priorityScore ?? o.priorityBreakdown?.overallPriority ?? 0,
      evidenceStrength: o.priorityBreakdown?.evidenceStrength ?? null,
      supportingEventIds: o.supportingEventIds || [],
      explainability: o.priorityBreakdown?.explainability || null
    })),
    ...recommendations.map((r) => ({
      kind: 'recommendation',
      id: r.id || null,
      title: r.title,
      category: r.category,
      priority: r.priority,
      priorityScore: r.priorityScore ?? r.priorityBreakdown?.overallPriority ?? 0,
      evidenceStrength: r.priorityBreakdown?.evidenceStrength ?? null,
      supportingEventIds: r.supportingEventIds || [],
      explainability: r.priorityBreakdown?.explainability || null
    }))
  ];

  return items.sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));
}
