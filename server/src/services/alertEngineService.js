/**
 * CompIntel AI - Early Warning & Continuous Intelligence Alert Engine (Phase 5)
 *
 * Evaluates newly discovered research events and validated threats/movements
 * to generate deduplicated persistent alerts without uncontrolled polling.
 * Enforces evidence quality ceilings (never emits CRITICAL alert from weak/snippet-only evidence).
 */

import { strategicRepository } from '../repositories/strategicRepository.js';
import { scoreIntelligenceFinding } from './intelligencePrioritizationService.js';
import { logger } from '../utils/logger.js';

function normalizeThreatSeverityForEvidence(severity, evidenceQuality) {
  const upper = String(severity || 'MEDIUM').toUpperCase();
  if (evidenceQuality !== 'full_page' && upper === 'CRITICAL') {
    return 'HIGH';
  }
  if (!evidenceQuality || evidenceQuality === 'unverified') {
    return upper === 'CRITICAL' || upper === 'HIGH' ? 'MEDIUM' : upper;
  }
  return ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(upper) ? upper : 'MEDIUM';
}

export const alertEngineService = {
  /**
   * Evaluates newly indexed events from a completed research run for early-warning alerts.
   * Non-fatal: logging/DB failures here do not abort the research run response.
   */
  async evaluateResearchRunEvents({ competitor, researchRunId, newEvents = [] }) {
    if (!competitor?.id || !Array.isArray(newEvents) || newEvents.length === 0) {
      return [];
    }

    const highSignalCategories = new Set(['Pricing', 'Product', 'M&A', 'Partnership', 'Leadership', 'Strategy']);
    const createdAlerts = [];

    for (const evt of newEvents) {
      try {
        const isHighSignal = highSignalCategories.has(evt.category) || evt.severity === 'CRITICAL' || evt.severity === 'HIGH';
        if (!isHighSignal && evt.evidenceQuality !== 'full_page') {
          continue;
        }

        const safeSeverity = normalizeThreatSeverityForEvidence(evt.severity, evt.evidenceQuality);
        const score = scoreIntelligenceFinding({
          evidenceQuality: evt.evidenceQuality,
          supportingSourceIds: evt.sourceId ? [evt.sourceId] : [],
          referenceDate: evt.eventDate || evt.publicationDate,
          category: evt.category,
          text: `${evt.title} ${evt.description || ''}`,
          strategicFocus: competitor.strategicFocus || [],
          impactLabel: safeSeverity === 'CRITICAL' ? 'Critical' : (safeSeverity === 'HIGH' ? 'High' : 'Medium'),
          urgencyLabel: safeSeverity === 'CRITICAL' || safeSeverity === 'HIGH' ? 'High' : 'Medium'
        });

        const dedupeKey = `event:${evt.id}`;
        const result = await strategicRepository.upsertAlertIfNew({
          competitorId: competitor.id,
          researchRunId,
          eventId: evt.id,
          dedupeKey,
          title: `New ${evt.category} Signal: ${evt.title}`,
          description: evt.description || evt.summary || evt.title,
          category: evt.category || 'General',
          severity: safeSeverity,
          priorityScore: score.overallPriority,
          supportingEventIds: [evt.id],
          supportingSourceIds: evt.sourceId ? [evt.sourceId] : []
        });

        if (result.created) {
          createdAlerts.push(result.alert);
        }
      } catch (err) {
        logger.warn('[AlertEngine] Failed to create alert for research event:', {
          competitorId: competitor.id,
          eventId: evt.id,
          error: err?.message
        });
      }
    }

    return createdAlerts;
  },

  /**
   * Evaluates high-priority threats and movements discovered during multi-agent analysis.
   */
  async evaluateStrategicAlerts({ competitor, movements = [], threats = [] }) {
    if (!competitor?.id) return [];
    const createdAlerts = [];

    for (const t of threats) {
      try {
        const score = t.priorityScore ?? t.priorityBreakdown?.overallPriority ?? 0;
        if (score < 60 && t.severity !== 'CRITICAL' && t.severity !== 'HIGH') continue;

        const safeSeverity = normalizeThreatSeverityForEvidence(t.severity, t.evidenceQuality);
        const normKey = `threat:${String(t.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 100)}`;
        const res = await strategicRepository.upsertAlertIfNew({
          competitorId: competitor.id,
          dedupeKey: normKey,
          title: `Threat Alert: ${t.title}`,
          description: t.rationale || t.description || t.title,
          category: t.category || 'Threat',
          severity: safeSeverity,
          priorityScore: score,
          supportingEventIds: t.supportingEventIds || [],
          supportingSourceIds: t.supportingSourceIds || []
        });
        if (res.created) createdAlerts.push(res.alert);
      } catch (err) {
        logger.warn('[AlertEngine] Threat alert generation skipped:', { error: err?.message });
      }
    }

    for (const m of movements) {
      try {
        if (m.isNewlyDiscoveredOnly || (m.priorityScore ?? 0) < 70) continue;
        const normKey = `movement:${String(m.category || '').toLowerCase()}:${String(m.newState || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80)}`;
        const res = await strategicRepository.upsertAlertIfNew({
          competitorId: competitor.id,
          dedupeKey: normKey,
          title: `Competitor Movement (${m.category}): ${m.newState}`,
          description: m.whyItMatters || m.description,
          category: m.category || 'General',
          severity: m.evidenceQuality === 'full_page' ? 'HIGH' : 'MEDIUM',
          priorityScore: m.priorityScore ?? null,
          supportingEventIds: m.supportingEventIds || [],
          supportingSourceIds: m.supportingSourceIds || []
        });
        if (res.created) createdAlerts.push(res.alert);
      } catch (err) {
        logger.warn('[AlertEngine] Movement alert generation skipped:', { error: err?.message });
      }
    }

    return createdAlerts;
  },

  async listAlerts(filters) {
    return strategicRepository.listAlerts(filters);
  },

  async transitionAlertStatus(alertId, nextStatus, statusNote = null) {
    return strategicRepository.updateAlertStatus(alertId, nextStatus, statusNote);
  }
};
