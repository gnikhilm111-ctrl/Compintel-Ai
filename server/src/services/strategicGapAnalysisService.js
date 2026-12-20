/**
 * CompIntel AI - Comparative Strategic Gap Analysis Service (Phase 5)
 *
 * Compares a subject competitor against one or more tracked competitors across
 * 8 structured intelligence dimensions using strictly persisted PostgreSQL profile
 * and event records. Marks missing evidence explicitly as "Unknown / Not Assessed"
 * and never infers capability gaps from missing data.
 */

import { competitorRepository } from '../repositories/competitorRepository.js';
import { eventRepository } from '../repositories/eventRepository.js';
import { strategicRepository } from '../repositories/strategicRepository.js';
import { invokeStructuredAgentLlm } from '../agents/agentExecutionHelper.js';
import { sharedGroqRateLimitCoordinator } from './groqRateLimitCoordinator.js';

export const GAP_DIMENSIONS = [
  { key: 'product_capabilities', label: 'Product Capabilities', categories: ['Product', 'Feature'] },
  { key: 'pricing_positioning', label: 'Pricing & Positioning', categories: ['Pricing', 'Messaging', 'Marketing'] },
  { key: 'technology_adoption', label: 'Technology Adoption', categories: ['Patent', 'Feature', 'Product'] },
  { key: 'market_presence', label: 'Market Presence', categories: ['Marketing', 'M&A'] },
  { key: 'product_innovation', label: 'Product Innovation', categories: ['Product', 'Patent', 'Feature'] },
  { key: 'partnerships', label: 'Partnerships', categories: ['Partnership'] },
  { key: 'customer_segments', label: 'Customer Segments', categories: ['Messaging', 'Strategy'] },
  { key: 'strategic_focus', label: 'Strategic Focus', categories: ['Strategy', 'Leadership', 'M&A', 'Hiring'] }
];

function summarizeEntityDimension(comp, events, dim) {
  const matchedEvents = events.filter((e) => dim.categories.includes(e.category));
  const staticFacts = [];

  if (dim.key === 'technology_adoption' && Array.isArray(comp.techStack) && comp.techStack.length > 0) {
    staticFacts.push(`Reported tech stack: ${comp.techStack.join(', ')}`);
  }
  if (dim.key === 'strategic_focus' && Array.isArray(comp.strategicFocus) && comp.strategicFocus.length > 0) {
    staticFacts.push(`Declared pillars: ${comp.strategicFocus.join(', ')}`);
  }
  if (dim.key === 'market_presence' && comp.marketShare) {
    staticFacts.push(`Market share: ${comp.marketShare}`);
  }

  if (matchedEvents.length === 0 && staticFacts.length === 0) {
    return {
      status: 'Unknown / Not Assessed',
      summary: 'Unknown / Not Assessed — insufficient persisted evidence in this dimension.',
      eventCount: 0,
      supportingEventIds: []
    };
  }

  const eventSummaries = matchedEvents.slice(0, 3).map((e) => e.title);
  const parts = [...staticFacts, ...eventSummaries];
  return {
    status: matchedEvents.length >= 2 ? 'Evidenced' : 'Limited Evidence',
    summary: parts.join(' | '),
    eventCount: matchedEvents.length,
    supportingEventIds: matchedEvents.map((e) => e.id)
  };
}

export const strategicGapAnalysisService = {
  async compareCompetitors({
    subjectCompetitorId,
    comparedCompetitorIds = [],
    analysisRunId = null,
    llmFn = null,
    rateLimitCoordinator = sharedGroqRateLimitCoordinator
  }) {
    const subject = await competitorRepository.findByIdOrSlug(subjectCompetitorId);
    if (!subject) {
      const err = new Error(`Subject competitor '${subjectCompetitorId}' not found.`);
      err.statusCode = 404;
      throw err;
    }

    const targets = [];
    if (Array.isArray(comparedCompetitorIds) && comparedCompetitorIds.length > 0) {
      for (const cid of comparedCompetitorIds.slice(0, 5)) {
        const found = await competitorRepository.findByIdOrSlug(cid);
        if (found && found.id !== subject.id && !targets.some((t) => t.id === found.id)) {
          targets.push(found);
        }
      }
    } else {
      const all = await competitorRepository.listAll();
      for (const comp of all) {
        if (comp.id !== subject.id) {
          targets.push(comp);
        }
        if (targets.length >= 3) break;
      }
    }

    if (targets.length === 0) {
      const limitations = ['At least two tracked competitors are required to perform comparative strategic gap analysis.'];
      const emptyGap = await strategicRepository.saveGapAnalysis({
        subjectCompetitorId: subject.id,
        comparedCompetitorIds: [],
        analysisRunId,
        dimensions: [],
        comparativeStrengths: [],
        comparativeWeaknesses: [],
        differentiationAreas: [],
        competitiveGaps: [],
        researchGaps: GAP_DIMENSIONS.map((d) => `Collect evidence for ${subject.name} (${d.label}).`),
        improvementOpportunities: [],
        limitations
      });
      return emptyGap;
    }

    const entities = [subject, ...targets];
    const eventsByCompetitor = new Map();
    const validEventIds = new Set();

    await Promise.all(
      entities.map(async (c) => {
        const evts = await eventRepository.getByCompetitor(c.id);
        eventsByCompetitor.set(c.id, evts);
        for (const e of evts) validEventIds.add(e.id);
      })
    );

    const dimensions = GAP_DIMENSIONS.map((dim) => {
      const byCompetitor = {};
      for (const c of entities) {
        byCompetitor[c.id] = {
          competitorId: c.id,
          competitorName: c.name,
          ...summarizeEntityDimension(c, eventsByCompetitor.get(c.id) || [], dim)
        };
      }
      return {
        dimensionKey: dim.key,
        dimensionLabel: dim.label,
        byCompetitor
      };
    });

    const researchGaps = [];
    for (const d of dimensions) {
      const subjCell = d.byCompetitor[subject.id];
      if (subjCell?.status === 'Unknown / Not Assessed') {
        researchGaps.push(`${subject.name}: insufficient data in ${d.dimensionLabel} (marked Unknown / Not Assessed).`);
      }
      for (const peer of targets) {
        if (d.byCompetitor[peer.id]?.status === 'Unknown / Not Assessed') {
          researchGaps.push(`${peer.name}: insufficient data in ${d.dimensionLabel} (marked Unknown / Not Assessed).`);
        }
      }
    }

    // Deterministic evidence-backed baseline comparisons
    const comparativeStrengths = [];
    const competitiveGaps = [];
    const differentiationAreas = [];
    const improvementOpportunities = [];
    const limitations = [
      'Comparisons reflect ONLY persisted PostgreSQL profile and event records; unassessed dimensions are never treated as weaknesses.'
    ];

    for (const d of dimensions) {
      const subjCell = d.byCompetitor[subject.id];
      const peerCellsWithEvidence = targets
        .map((t) => d.byCompetitor[t.id])
        .filter((cell) => cell && cell.eventCount > 0);

      if (subjCell.eventCount > 0 && peerCellsWithEvidence.length === 0 && targets.some((t) => d.byCompetitor[t.id].status === 'Unknown / Not Assessed')) {
        differentiationAreas.push({
          dimension: d.dimensionLabel,
          note: `${subject.name} has persisted activity in ${d.dimensionLabel} (${subjCell.summary}); peers remain Unknown / Not Assessed.`,
          supportingEventIds: subjCell.supportingEventIds
        });
      }

      if (subjCell.status === 'Unknown / Not Assessed' && peerCellsWithEvidence.length > 0) {
        const peerRef = peerCellsWithEvidence[0];
        competitiveGaps.push({
          dimension: d.dimensionLabel,
          gap: `${peerRef.competitorName} shows verified activity (${peerRef.summary}), whereas ${subject.name} lacks persisted evidence (Unknown / Not Assessed).`,
          supportingEventIds: peerRef.supportingEventIds
        });
      }
    }

    // Optional LLM enrichment when Groq is configured or mocked llmFn provided
    let comparativeWeaknesses = [];
    const llmExec = await invokeStructuredAgentLlm({
      systemPrompt: `You are CompIntel AI's Strategic Gap Analyst.
Compare subject competitor "${subject.name}" against peers using strictly the provided dimensional evidence matrix.
RULES:
1. NEVER invent capabilities or fill "Unknown / Not Assessed" with assumptions.
2. NEVER interpret missing evidence as weakness.
3. Every entry must include valid "supportingEventIds" from the provided cells.
4. Output ONLY valid JSON:
{
  "comparativeStrengths": [{ "dimension": "...", "observation": "...", "supportingEventIds": ["..."] }],
  "comparativeWeaknesses": [{ "dimension": "...", "observation": "...", "supportingEventIds": ["..."] }],
  "improvementOpportunities": [{ "title": "...", "rationale": "...", "supportingEventIds": ["..."] }]
}`,
      userMessage: `Analyze strategic gaps for ${subject.name} vs ${targets.map((t) => t.name).join(', ')}.`,
      memoryContext: dimensions,
      competitorData: { subjectId: subject.id, subjectName: subject.name, peerIds: targets.map((t) => t.id) },
      llmFn,
      maxTokens: 1200,
      rateLimitCoordinator
    }).catch(() => ({ mode: 'failed', parsed: null }));

    if (llmExec?.mode === 'llm' && llmExec.parsed) {
      const cleanEvidenceItems = (arr, fieldKey) => (Array.isArray(arr) ? arr : [])
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
          dimension: String(item.dimension || item.title || 'General').slice(0, 120),
          [fieldKey]: String(item[fieldKey] || item.observation || item.rationale || '').slice(0, 600),
          supportingEventIds: (Array.isArray(item.supportingEventIds) ? item.supportingEventIds : [])
            .filter((eid) => validEventIds.has(String(eid)))
        }))
        .filter((item) => item[fieldKey] && (validEventIds.size === 0 || item.supportingEventIds.length > 0));

      comparativeStrengths.push(...cleanEvidenceItems(llmExec.parsed.comparativeStrengths, 'observation'));
      comparativeWeaknesses = cleanEvidenceItems(llmExec.parsed.comparativeWeaknesses, 'observation');
      improvementOpportunities.push(...cleanEvidenceItems(llmExec.parsed.improvementOpportunities, 'rationale'));
    } else {
      limitations.push('Automated comparative LLM narrative skipped (GROQ_API_KEY unconfigured or unavailable); structured evidence matrix preserved.');
    }

    return strategicRepository.saveGapAnalysis({
      subjectCompetitorId: subject.id,
      comparedCompetitorIds: targets.map((t) => t.id),
      analysisRunId,
      dimensions,
      comparativeStrengths,
      comparativeWeaknesses,
      differentiationAreas,
      competitiveGaps,
      researchGaps,
      improvementOpportunities,
      limitations
    });
  }
};
