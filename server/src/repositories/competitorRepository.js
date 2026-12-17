/**
 * CompIntel AI - Competitor Repository (PostgreSQL via Prisma)
 */

import { getPrismaClient, wrapDatabaseError } from '../db/prismaClient.js';

export function slugifyCompetitorName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function formatCompetitorSummary(comp) {
  const events = Array.isArray(comp.events) ? comp.events : [];
  const sorted = [...events].sort((a, b) => {
    const tA = a.eventDate || a.publicationDate || a.detectedAt || a.createdAt;
    const tB = b.eventDate || b.publicationDate || b.detectedAt || b.createdAt;
    return new Date(tB || 0).getTime() - new Date(tA || 0).getTime();
  });

  const latest = sorted[0] || null;
  const latestDateRaw = latest ? (latest.eventDate || latest.publicationDate || latest.detectedAt) : null;
  const latestEventDate = latestDateRaw ? new Date(latestDateRaw).toISOString().split('T')[0] : null;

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
    memoryEventCount: comp._count?.events ?? events.length,
    latestEventDate,
    recentShift: latest?.title || null
  };
}

export const competitorRepository = {
  async listAll() {
    try {
      const prisma = getPrismaClient();
      const rows = await prisma.competitor.findMany({
        orderBy: [{ createdAt: 'asc' }],
        include: {
          _count: { select: { events: true, sources: true, researchRuns: true } },
          events: {
            orderBy: [{ eventDate: 'desc' }, { detectedAt: 'desc' }],
            take: 1,
            select: {
              id: true,
              title: true,
              eventDate: true,
              publicationDate: true,
              detectedAt: true
            }
          }
        }
      });
      return rows.map(formatCompetitorSummary);
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to list competitors from database.');
    }
  },

  async findByIdOrSlug(idOrSlug) {
    if (typeof idOrSlug !== 'string' || !idOrSlug.trim()) return null;
    const key = idOrSlug.trim();
    const keyLower = key.toLowerCase();

    try {
      const prisma = getPrismaClient();
      const row = await prisma.competitor.findFirst({
        where: {
          OR: [
            { id: key },
            { slug: keyLower },
            { name: { equals: key, mode: 'insensitive' } }
          ]
        }
      });
      return row || null;
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to retrieve competitor.');
    }
  },

  async getDetailedProfile(idOrSlug) {
    if (typeof idOrSlug !== 'string' || !idOrSlug.trim()) return null;
    const key = idOrSlug.trim();
    const keyLower = key.toLowerCase();

    try {
      const prisma = getPrismaClient();
      const comp = await prisma.competitor.findFirst({
        where: {
          OR: [
            { id: key },
            { slug: keyLower },
            { name: { equals: key, mode: 'insensitive' } }
          ]
        },
        include: {
          events: {
            orderBy: [{ eventDate: 'desc' }, { detectedAt: 'desc' }],
            include: { source: true }
          },
          sources: {
            orderBy: { retrievedAt: 'desc' },
            take: 25
          },
          researchRuns: {
            orderBy: { startedAt: 'desc' },
            take: 10
          }
        }
      });

      return comp || null;
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to load competitor profile.');
    }
  },

  async getAllIdsAndSlugs() {
    try {
      const prisma = getPrismaClient();
      const rows = await prisma.competitor.findMany({
        select: { id: true, slug: true }
      });
      const ids = [];
      for (const r of rows) {
        ids.push(r.id.toLowerCase());
        if (r.slug) ids.push(r.slug.toLowerCase());
      }
      return Array.from(new Set(ids));
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to query competitor identifiers.');
    }
  },

  async create(data) {
    try {
      const prisma = getPrismaClient();
      const baseSlug = slugifyCompetitorName(data.slug || data.name);
      if (!baseSlug) {
        const err = new Error('Competitor name must contain alphanumeric characters.');
        err.statusCode = 400;
        throw err;
      }

      const existing = await prisma.competitor.findFirst({
        where: {
          OR: [
            { slug: baseSlug },
            { name: { equals: data.name.trim(), mode: 'insensitive' } }
          ]
        }
      });

      if (existing) {
        const dupErr = new Error(`Competitor '${data.name.trim()}' already exists.`);
        dupErr.statusCode = 409;
        throw dupErr;
      }

      const created = await prisma.competitor.create({
        data: {
          id: data.id || baseSlug,
          slug: baseSlug,
          name: data.name.trim(),
          website: data.website || null,
          industry: data.industry || 'General',
          description: data.description || '',
          tagline: data.tagline || null,
          strategicFocus: Array.isArray(data.strategicFocus) ? data.strategicFocus : [],
          techStack: Array.isArray(data.techStack) ? data.techStack : [],
          headquarters: data.headquarters || null,
          employees: data.employees || null,
          funding: data.funding || null,
          founded: data.founded || null,
          threatLevel: data.threatLevel || 'MEDIUM',
          threatScore: typeof data.threatScore === 'number' ? data.threatScore : 50,
          marketShare: data.marketShare || null,
          isDemo: Boolean(data.isDemo)
        }
      });

      return formatCompetitorSummary({ ...created, events: [] });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to create competitor.');
    }
  },

  async update(idOrSlug, data) {
    try {
      const prisma = getPrismaClient();
      const existing = await competitorRepository.findByIdOrSlug(idOrSlug);
      if (!existing) return null;

      const updatePayload = {};
      if (data.name !== undefined) updatePayload.name = data.name.trim();
      if (data.website !== undefined) updatePayload.website = data.website;
      if (data.industry !== undefined) updatePayload.industry = data.industry;
      if (data.description !== undefined) updatePayload.description = data.description;
      if (data.tagline !== undefined) updatePayload.tagline = data.tagline;
      if (data.strategicFocus !== undefined) updatePayload.strategicFocus = data.strategicFocus;
      if (data.techStack !== undefined) updatePayload.techStack = data.techStack;
      if (data.headquarters !== undefined) updatePayload.headquarters = data.headquarters;
      if (data.employees !== undefined) updatePayload.employees = data.employees;
      if (data.funding !== undefined) updatePayload.funding = data.funding;
      if (data.founded !== undefined) updatePayload.founded = data.founded;
      if (data.threatLevel !== undefined) updatePayload.threatLevel = data.threatLevel;
      if (data.threatScore !== undefined) updatePayload.threatScore = data.threatScore;
      if (data.marketShare !== undefined) updatePayload.marketShare = data.marketShare;

      const updated = await prisma.competitor.update({
        where: { id: existing.id },
        data: updatePayload,
        include: {
          _count: { select: { events: true } },
          events: {
            orderBy: [{ eventDate: 'desc' }, { detectedAt: 'desc' }],
            take: 1
          }
        }
      });

      return formatCompetitorSummary(updated);
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to update competitor.');
    }
  },

  async remove(idOrSlug) {
    try {
      const prisma = getPrismaClient();
      const existing = await competitorRepository.findByIdOrSlug(idOrSlug);
      if (!existing) return null;

      await prisma.competitor.delete({
        where: { id: existing.id }
      });

      return { id: existing.id, slug: existing.slug, name: existing.name };
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to delete competitor.');
    }
  }
};
