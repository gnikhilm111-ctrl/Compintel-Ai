/**
 * CompIntel AI - Function Tools for Agent Engine
 *
 * Strictly separates read-only query tools from mutating write tools.
 * Read-only LLM tool-calling schemas never expose `storeCompetitorEvent`.
 * Any mutating operation requires explicit application-side authorization and schema validation.
 */

import { eventService } from '../services/eventService.js';
import { competitorService } from '../services/competitorService.js';
import { logger } from '../utils/logger.js';
import { validateEventPayload } from '../utils/validation.js';

// =========================================================================
// READ-ONLY TOOLS (Safe for explicit opt-in LLM tool execution)
// =========================================================================

// Tool 1: getCompetitorMemory
export async function getCompetitorMemory({ competitorId, query }: { competitorId?: string; query?: string }) {
  logger.info(`[TOOL:getCompetitorMemory] competitorId="${competitorId}", query="${query}"`);
  return eventService.getEvents({ competitorId, query, limit: 10 });
}

// Tool 2: getCompetitorTimeline
export async function getCompetitorTimeline({
  competitorId,
  startDate,
  endDate
}: {
  competitorId?: string;
  startDate?: string;
  endDate?: string;
}) {
  logger.info(`[TOOL:getCompetitorTimeline] competitorId="${competitorId}", startDate="${startDate}", endDate="${endDate}"`);
  let events = competitorId
    ? await eventService.getEventsByCompetitor(competitorId)
    : await eventService.getEvents({ limit: 100 });

  if (!Array.isArray(events)) events = [];

  if (startDate) {
    events = events.filter((e) => e.date && new Date(e.date) >= new Date(startDate));
  }
  if (endDate) {
    events = events.filter((e) => e.date && new Date(e.date) <= new Date(endDate));
  }

  return events.sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());
}

// Tool 3: compareCompetitors
export async function compareCompetitors({ competitorA, competitorB }: { competitorA: string; competitorB: string }) {
  logger.info(`[TOOL:compareCompetitors] competitorA="${competitorA}", competitorB="${competitorB}"`);

  const compA = await competitorService.getCompetitorById(competitorA);
  const compB = await competitorService.getCompetitorById(competitorB);

  return {
    competitorA: compA ? {
      name: compA.name,
      category: compA.category,
      threatScore: compA.threatScore,
      threatLevel: compA.threatLevel,
      marketShare: compA.marketShare,
      strategicFocus: compA.strategicFocus,
      techStack: compA.techStack,
      memoryEventCount: compA.events?.length || 0
    } : null,
    competitorB: compB ? {
      name: compB.name,
      category: compB.category,
      threatScore: compB.threatScore,
      threatLevel: compB.threatLevel,
      marketShare: compB.marketShare,
      strategicFocus: compB.strategicFocus,
      techStack: compB.techStack,
      memoryEventCount: compB.events?.length || 0
    } : null,
    keyDifferentiators: [
      `${compA?.name || competitorA} threat score is ${compA?.threatScore}/100 vs ${compB?.name || competitorB}'s ${compB?.threatScore}/100`,
      `${compA?.name || competitorA} primary focus: ${compA?.strategicFocus?.[0] || 'N/A'}`,
      `${compB?.name || competitorB} primary focus: ${compB?.strategicFocus?.[0] || 'N/A'}`
    ]
  };
}

export const readOnlyToolHandlers: Record<string, Function> = {
  getCompetitorMemory,
  getCompetitorTimeline,
  compareCompetitors
};

// Backward-compatible alias strictly restricted to read-only tools
export const toolHandlers: Record<string, Function> = readOnlyToolHandlers;

export const readOnlyToolsSchema = [
  {
    type: 'function',
    function: {
      name: 'getCompetitorMemory',
      description: 'Query long-term Hindsight memory nodes for a specific competitor or keyword search.',
      parameters: {
        type: 'object',
        properties: {
          competitorId: { type: 'string', description: 'Target competitor ID (e.g. novastack, cloudforge, datapilot)' },
          query: { type: 'string', description: 'Search query or keyword' }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'getCompetitorTimeline',
      description: 'Retrieve chronological event timeline for a competitor within optional date range.',
      parameters: {
        type: 'object',
        properties: {
          competitorId: { type: 'string', description: 'Target competitor ID (e.g. novastack, cloudforge, datapilot)' },
          startDate: { type: 'string', description: 'Filter start date (YYYY-MM-DD)' },
          endDate: { type: 'string', description: 'Filter end date (YYYY-MM-DD)' }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'compareCompetitors',
      description: 'Compare two competitors side-by-side across threat levels, tech stack, and strategic focus.',
      parameters: {
        type: 'object',
        properties: {
          competitorA: { type: 'string', description: 'First competitor ID (e.g. novastack)' },
          competitorB: { type: 'string', description: 'Second competitor ID (e.g. cloudforge)' }
        },
        required: ['competitorA', 'competitorB']
      }
    }
  }
];

// =========================================================================
// MUTATING TOOLS (NEVER exposed to read-only LLM workflows)
// Requires explicit server-side `executionContext.authorized === true`.
// =========================================================================

export async function storeCompetitorEvent(
  {
    competitor,
    date,
    category,
    title,
    description,
    source
  }: {
    competitor: string;
    date?: string;
    category?: string;
    title: string;
    description: string;
    source?: string;
  },
  executionContext: { authorized?: boolean } = {}
) {
  if (!executionContext || executionContext.authorized !== true) {
    logger.warn('[TOOL:storeCompetitorEvent] Rejected unauthorized mutating tool invocation.');
    return {
      success: false,
      error: 'Unauthorized: mutating memory writes require explicit application-side authorization.'
    };
  }

  logger.info(`[TOOL:storeCompetitorEvent] competitor="${competitor}", title="${title}"`);

  const validIds = await competitorService.getValidCompetitorIds();
  const validation = validateEventPayload(
    {
      competitorId: competitor,
      date,
      category: category || 'General',
      title,
      summary: description,
      sourceUrl: source
    },
    validIds
  );

  if (!validation.valid) {
    return {
      success: false,
      error: validation.errors.join(' ')
    };
  }

  const createdEvent = await eventService.createEvent(validation.data);

  return {
    success: true,
    message: 'Event successfully indexed into memory',
    event: createdEvent
  };
}

export const mutatingToolHandlers: Record<string, Function> = {
  storeCompetitorEvent
};

// Expose ONLY read-only tools in default agentToolsSchema
export const agentToolsSchema = readOnlyToolsSchema;
