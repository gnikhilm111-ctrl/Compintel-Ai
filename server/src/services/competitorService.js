/**
 * CompIntel AI - Competitor Service
 * Backed canonically by PostgreSQL (via Prisma repositories).
 * Hindsight Cloud is used optionally for semantic trajectory context without blocking DB operations.
 */

import { competitorRepository } from '../repositories/competitorRepository.js';
import { eventRepository, mapEventRecord } from '../repositories/eventRepository.js';
import { hindsightMemoryService, isHindsightConfigured } from './hindsightMemoryService.js';

export const competitorService = {
  getAllCompetitors: async () => {
    return competitorRepository.listAll();
  },

  getCompetitorById: async (idOrSlug) => {
    const comp = await competitorRepository.getDetailedProfile(idOrSlug);
    if (!comp) return null;

    const events = Array.isArray(comp.events) ? comp.events.map(mapEventRecord) : [];
    const latest = events[0] || null;

    let trajectory = null;
    if (isHindsightConfigured()) {
      try {
        trajectory = await hindsightMemoryService.getStrategicTrajectory(comp.id);
      } catch {
        trajectory = null;
      }
    }

    return {
      id: comp.id,
      slug: comp.slug,
      name: comp.name,
      website: comp.website || null,
      industry: comp.industry,
      category: comp.industry,
      tagline: comp.tagline || null,
      description: comp.description || '',
      strategicFocus: Array.isArray(comp.strategicFocus) ? comp.strategicFocus : [],
      techStack: Array.isArray(comp.techStack) ? comp.techStack : [],
      headquarters: comp.headquarters || null,
      employees: comp.employees || null,
      funding: comp.funding || null,
      founded: comp.founded || null,
      threatLevel: comp.threatLevel || 'MEDIUM',
      threatScore: typeof comp.threatScore === 'number' ? comp.threatScore : 50,
      marketShare: comp.marketShare || null,
      isDemo: Boolean(comp.isDemo),
      createdAt: comp.createdAt,
      updatedAt: comp.updatedAt,
      events,
      sources: Array.isArray(comp.sources) ? comp.sources : [],
      researchRuns: Array.isArray(comp.researchRuns) ? comp.researchRuns : [],
      memoryEventCount: events.length,
      latestEventDate: latest?.date || null,
      recentShift: latest?.title || null,
      trajectory
    };
  },

  getValidCompetitorIds: async () => {
    return competitorRepository.getAllIdsAndSlugs();
  },

  getDashboardStats: async () => {
    return eventRepository.getStatsAggregate();
  },

  createCompetitor: async (data) => {
    return competitorRepository.create(data);
  },

  updateCompetitor: async (idOrSlug, data) => {
    return competitorRepository.update(idOrSlug, data);
  },

  deleteCompetitor: async (idOrSlug) => {
    return competitorRepository.remove(idOrSlug);
  }
};
