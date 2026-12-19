/**
 * CompIntel AI - Competitive Event Repository (PostgreSQL via Prisma)
 */

import {
  getPrismaClient,
  runInTransaction,
  wrapDatabaseError
} from '../db/prismaClient.js';
import { normalizeUrlForDedupe } from '../utils/contentExtractor.js';
import { isValidHttpUrl, isValidIsoDate } from '../utils/validation.js';

function toDateOnlyOrNull(isoStr) {
  if (!isoStr || !isValidIsoDate(String(isoStr))) return null;
  return new Date(`${String(isoStr).trim()}T00:00:00.000Z`);
}

function formatDateIsoOrNull(dt) {
  if (!dt) return null;
  const parsed = dt instanceof Date ? dt : new Date(dt);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().split('T')[0];
}

export function normalizeEventTitle(title) {
  return String(title || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function getEvidenceRank(quality) {
  if (quality === 'full_page') return 2;
  if (quality === 'snippet_only') return 1;
  return 0;
}

export function mapEventRecord(row) {
  const sourceUrlRaw = row.source?.url || null;
  const safeSource = isValidHttpUrl(sourceUrlRaw) ? sourceUrlRaw : null;
  const eventDate = formatDateIsoOrNull(row.eventDate);
  const publicationDate = formatDateIsoOrNull(row.publicationDate);
  const date = eventDate || publicationDate || null;

  return {
    id: row.id,
    competitorId: row.competitorId,
    competitorName: row.competitor?.name || row.competitorId,
    competitor: row.competitor?.name || row.competitorId,
    sourceId: row.sourceId || null,
    researchRunId: row.researchRunId || null,
    title: row.title,
    summary: row.description,
    description: row.description,
    category: row.category,
    severity: row.severity,
    impactScore: row.impactScore ?? null,
    date,
    eventDate,
    publicationDate,
    detectedAt: row.detectedAt ? new Date(row.detectedAt).toISOString() : null,
    strategicShift: row.strategicImplications || '',
    strategicImplications: row.strategicImplications || '',
    tags: Array.isArray(row.tags) ? row.tags : [],
    sourceUrl: safeSource,
    source: safeSource,
    sourceTitle: row.source?.title || null,
    evidenceExcerpt: row.evidenceExcerpt || null,
    evidenceQuality: row.evidenceQuality || null,
    extractionStatus: row.extractionStatus || null,
    confidence: typeof row.confidence === 'number' ? row.confidence : null,
    hindsightMemoryId: row.hindsightMemoryId || null,
    hindsightSyncedAt: row.hindsightSyncedAt ? new Date(row.hindsightSyncedAt).toISOString() : null,
    hindsightSyncStatus: row.hindsightSyncStatus || 'pending',
    hindsightSyncError: row.hindsightSyncError || null,
    hindsightSyncAttempts: typeof row.hindsightSyncAttempts === 'number' ? row.hindsightSyncAttempts : 0,
    hindsightLastAttemptAt: row.hindsightLastAttemptAt ? new Date(row.hindsightLastAttemptAt).toISOString() : null,
    storageMode: 'postgresql',
    hindsightVectorSimilarity: null
  };
}

export const eventRepository = {
  async queryEvents({ query = '', competitorId = null, category = null, limit = 50 } = {}) {
    const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0
      ? Math.min(Number(limit), 200)
      : 50;

    try {
      const prisma = getPrismaClient();
      const where = {};

      if (competitorId && String(competitorId).trim()) {
        const compKey = String(competitorId).trim().toLowerCase();
        where.competitor = {
          OR: [
            { id: String(competitorId).trim() },
            { slug: compKey }
          ]
        };
      }

      if (category && String(category).trim()) {
        where.category = { equals: String(category).trim(), mode: 'insensitive' };
      }

      if (query && String(query).trim()) {
        const q = String(query).trim();
        where.OR = [
          { title: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
          { category: { contains: q, mode: 'insensitive' } },
          { strategicImplications: { contains: q, mode: 'insensitive' } },
          { tags: { has: q } },
          { competitor: { name: { contains: q, mode: 'insensitive' } } }
        ];
      }

      const rows = await prisma.competitiveEvent.findMany({
        where,
        orderBy: [{ eventDate: 'desc' }, { detectedAt: 'desc' }],
        take: safeLimit,
        include: {
          competitor: { select: { id: true, name: true, slug: true } },
          source: true
        }
      });

      return rows.map(mapEventRecord);
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to query competitive events.');
    }
  },

  async getByCompetitor(competitorId) {
    return eventRepository.queryEvents({ competitorId, limit: 100 });
  },

  async getAllEvents(limit = 200) {
    return eventRepository.queryEvents({ limit });
  },

  async getStatsAggregate() {
    try {
      const prisma = getPrismaClient();
      const [totalCompetitors, totalEvents, criticalCount, threatAgg, datedEvents] = await Promise.all([
        prisma.competitor.count(),
        prisma.competitiveEvent.count(),
        prisma.competitiveEvent.count({ where: { severity: 'CRITICAL' } }),
        prisma.competitor.aggregate({ _avg: { threatScore: true } }),
        prisma.competitiveEvent.findMany({
          where: {
            OR: [{ eventDate: { not: null } }, { publicationDate: { not: null } }]
          },
          select: { eventDate: true, publicationDate: true },
          orderBy: [{ eventDate: 'desc' }, { publicationDate: 'desc' }]
        })
      ]);

      const dates = datedEvents
        .map((d) => formatDateIsoOrNull(d.eventDate || d.publicationDate))
        .filter(Boolean)
        .sort();

      return {
        totalCompetitors,
        totalMemoryEvents: totalEvents,
        criticalThreatsCount: criticalCount,
        averageThreatScore: threatAgg?._avg?.threatScore ? Math.round(threatAgg._avg.threatScore) : 0,
        aiConfidenceScore: null,
        activeShiftPeriod: dates.length > 0 ? `${dates[0]} to ${dates[dates.length - 1]}` : null
      };
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to compute dashboard statistics.');
    }
  },

  /**
   * Atomically creates or upgrades a ResearchSource + CompetitiveEvent inside a short-lived
   * Prisma transaction (never spanning external API requests). Correctly reuses an active `tx`
   * client if passed via `db`, or opens a lifecycle-guarded transaction on the root PrismaClient.
   */
  async createOrUpgradeEventWithSourceTx({ eventData, sourceData = null, db = null }) {
    try {
      const saved = await runInTransaction(async (tx) => {
        let sourceRecord = null;
        const candidateUrl = sourceData?.url || eventData.sourceUrl || null;

        if (candidateUrl && isValidHttpUrl(candidateUrl)) {
          const normUrl = normalizeUrlForDedupe(candidateUrl);
          let publisherDomain = null;
          try {
            publisherDomain = new URL(candidateUrl).hostname.toLowerCase();
          } catch {
            publisherDomain = null;
          }

          const existingSource = await tx.researchSource.findUnique({
            where: {
              competitorId_normalizedUrl: {
                competitorId: eventData.competitorId,
                normalizedUrl: normUrl
              }
            }
          });

          const incomingQuality = sourceData?.evidenceQuality || eventData.evidenceQuality || 'snippet_only';
          const incomingAccess = sourceData?.accessStatus || (incomingQuality === 'full_page' ? 'fetched' : 'snippet_only');

          if (existingSource) {
            const shouldUpgradeSource = getEvidenceRank(incomingQuality) > getEvidenceRank(existingSource.evidenceQuality);
            if (shouldUpgradeSource) {
              sourceRecord = await tx.researchSource.update({
                where: { id: existingSource.id },
                data: {
                  url: candidateUrl,
                  title: sourceData?.title || eventData.sourceTitle || existingSource.title,
                  publicationDate: toDateOnlyOrNull(sourceData?.publicationDate || eventData.publicationDate) || existingSource.publicationDate,
                  accessStatus: incomingAccess,
                  evidenceQuality: incomingQuality,
                  robotsPolicyStatus: sourceData?.robotsPolicyStatus || existingSource.robotsPolicyStatus,
                  researchRunId: eventData.researchRunId || existingSource.researchRunId,
                  retrievedAt: new Date(),
                  provenanceMetadata: sourceData?.provenanceMetadata ?? existingSource.provenanceMetadata
                }
              });
            } else {
              sourceRecord = existingSource;
            }
          } else {
            sourceRecord = await tx.researchSource.upsert({
              where: {
                competitorId_normalizedUrl: {
                  competitorId: eventData.competitorId,
                  normalizedUrl: normUrl
                }
              },
              create: {
                competitorId: eventData.competitorId,
                researchRunId: eventData.researchRunId || null,
                url: candidateUrl,
                normalizedUrl: normUrl,
                title: sourceData?.title || eventData.sourceTitle || null,
                publisherDomain,
                publicationDate: toDateOnlyOrNull(sourceData?.publicationDate || eventData.publicationDate),
                accessStatus: incomingAccess,
                evidenceQuality: incomingQuality,
                robotsPolicyStatus: sourceData?.robotsPolicyStatus || null,
                provenanceMetadata: sourceData?.provenanceMetadata ?? null
              },
              update: {}
            });
          }
        }

        const normTitle = normalizeEventTitle(eventData.title);
        const parsedEventDate = toDateOnlyOrNull(eventData.eventDate || eventData.date);
        const descText = eventData.description || eventData.summary || '';

        let existingEvent = null;
        if (eventData.id) {
          existingEvent = await tx.competitiveEvent.findUnique({ where: { id: eventData.id } });
        } else if (sourceRecord?.id) {
          existingEvent = await tx.competitiveEvent.findUnique({
            where: {
              competitorId_sourceId_normalizedTitle: {
                competitorId: eventData.competitorId,
                sourceId: sourceRecord.id,
                normalizedTitle: normTitle
              }
            }
          });
        } else {
          // Without a source URL, avoid rejecting distinct events sharing a title on different dates/descriptions
          existingEvent = await tx.competitiveEvent.findFirst({
            where: {
              competitorId: eventData.competitorId,
              sourceId: null,
              normalizedTitle: normTitle,
              eventDate: parsedEventDate,
              description: descText
            }
          });
        }

        if (existingEvent) {
          const existingRank = getEvidenceRank(existingEvent.evidenceQuality);
          const incomingRank = getEvidenceRank(eventData.evidenceQuality);
          if (incomingRank <= existingRank && !eventData.forceUpdate) {
            return await tx.competitiveEvent.findUnique({
              where: { id: existingEvent.id },
              include: {
                competitor: { select: { id: true, name: true, slug: true } },
                source: true
              }
            });
          }

          return await tx.competitiveEvent.update({
            where: { id: existingEvent.id },
            data: {
              sourceId: sourceRecord?.id || existingEvent.sourceId,
              researchRunId: eventData.researchRunId || existingEvent.researchRunId,
              description: eventData.description || eventData.summary || existingEvent.description,
              category: eventData.category || existingEvent.category,
              eventDate: toDateOnlyOrNull(eventData.eventDate || eventData.date) || existingEvent.eventDate,
              publicationDate: toDateOnlyOrNull(eventData.publicationDate) || existingEvent.publicationDate,
              evidenceQuality: eventData.evidenceQuality || existingEvent.evidenceQuality,
              extractionStatus: eventData.extractionStatus || existingEvent.extractionStatus,
              confidence: typeof eventData.confidence === 'number' ? eventData.confidence : existingEvent.confidence,
              evidenceExcerpt: eventData.evidenceExcerpt || existingEvent.evidenceExcerpt,
              strategicImplications: eventData.strategicImplications || eventData.strategicShift || existingEvent.strategicImplications,
              tags: Array.isArray(eventData.tags) && eventData.tags.length > 0 ? eventData.tags : existingEvent.tags
            },
            include: {
              competitor: { select: { id: true, name: true, slug: true } },
              source: true
            }
          });
        }

        return await tx.competitiveEvent.create({
          data: {
            ...(eventData.id ? { id: eventData.id } : {}),
            competitorId: eventData.competitorId,
            sourceId: sourceRecord?.id || null,
            researchRunId: eventData.researchRunId || null,
            title: eventData.title,
            normalizedTitle: normTitle,
            description: eventData.description || eventData.summary || '',
            category: eventData.category || 'General',
            eventDate: toDateOnlyOrNull(eventData.eventDate || eventData.date),
            publicationDate: toDateOnlyOrNull(eventData.publicationDate),
            severity: eventData.severity || 'MEDIUM',
            impactScore: Number.isFinite(Number(eventData.impactScore)) ? Number(eventData.impactScore) : null,
            evidenceQuality: eventData.evidenceQuality || null,
            extractionStatus: eventData.extractionStatus || null,
            confidence: typeof eventData.confidence === 'number' ? eventData.confidence : null,
            evidenceExcerpt: eventData.evidenceExcerpt || null,
            strategicImplications: eventData.strategicImplications || eventData.strategicShift || null,
            tags: Array.isArray(eventData.tags) ? eventData.tags : [],
            hindsightSyncStatus: 'pending'
          },
          include: {
            competitor: { select: { id: true, name: true, slug: true } },
            source: true
          }
        });
      }, { db, maxWait: 5_000, timeout: 10_000 });

      return mapEventRecord(saved);
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to store competitive event in database.');
    }
  },

  async markHindsightSynced(eventId, hindsightMemoryId) {
    try {
      const prisma = getPrismaClient();
      const now = new Date();
      await prisma.competitiveEvent.update({
        where: { id: eventId },
        data: {
          hindsightMemoryId: hindsightMemoryId ? String(hindsightMemoryId) : null,
          hindsightSyncedAt: now,
          hindsightSyncStatus: 'synced',
          hindsightSyncError: null,
          hindsightLastAttemptAt: now,
          hindsightSyncAttempts: { increment: 1 }
        }
      });
    } catch {
      // Non-fatal sync metadata update
    }
  },

  async markHindsightSyncFailure(eventId, errorMessage, status = 'failed') {
    try {
      const prisma = getPrismaClient();
      const now = new Date();
      const safeError = String(errorMessage || 'Hindsight sync failed.')
        .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
        .slice(0, 400);
      await prisma.competitiveEvent.update({
        where: { id: eventId },
        data: {
          hindsightSyncStatus: status === 'unconfigured' ? 'unconfigured' : 'failed',
          hindsightSyncError: safeError,
          hindsightLastAttemptAt: now,
          hindsightSyncAttempts: { increment: 1 }
        }
      });
    } catch {
      // Non-fatal sync metadata update
    }
  },

  async findUnsyncedForHindsight({ limit = 50, competitorId = null } = {}) {
    const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), 200) : 50;
    try {
      const prisma = getPrismaClient();
      const where = {
        hindsightSyncedAt: null,
        hindsightSyncStatus: { in: ['pending', 'failed', 'unconfigured'] }
      };
      if (competitorId && String(competitorId).trim()) {
        where.competitorId = String(competitorId).trim();
      }
      const rows = await prisma.competitiveEvent.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        take: safeLimit,
        include: {
          competitor: { select: { id: true, name: true, slug: true } },
          source: true
        }
      });
      return rows.map(mapEventRecord);
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to query unsynced events for Hindsight reconciliation.');
    }
  },

  async getHindsightSyncSummary() {
    try {
      const prisma = getPrismaClient();
      const [pending, synced] = await Promise.all([
        prisma.competitiveEvent.count({ where: { hindsightSyncStatus: 'pending' } }),
        prisma.competitiveEvent.count({ where: { hindsightSyncStatus: 'synced' } })
      ]);
      const [failed, unconfigured] = await Promise.all([
        prisma.competitiveEvent.count({ where: { hindsightSyncStatus: 'failed' } }),
        prisma.competitiveEvent.count({ where: { hindsightSyncStatus: 'unconfigured' } })
      ]);
      return { pending, synced, failed, unconfigured };
    } catch {
      return null;
    }
  }
};
