/**
 * CompIntel AI - Research Run & Source Repository (PostgreSQL via Prisma)
 */

import { getPrismaClient, wrapDatabaseError } from '../db/prismaClient.js';
import { normalizeUrlForDedupe } from '../utils/contentExtractor.js';
import { isValidHttpUrl, isValidIsoDate } from '../utils/validation.js';
import { getEvidenceRank } from './eventRepository.js';

function toDateOnlyOrNull(isoStr) {
  if (!isoStr || !isValidIsoDate(String(isoStr))) return null;
  return new Date(`${String(isoStr).trim()}T00:00:00.000Z`);
}

export const researchRepository = {
  async createRun({ competitorId, status = 'running', provider = null, topic = null, queriesExecuted = [] }) {
    try {
      const prisma = getPrismaClient();
      return await prisma.researchRun.create({
        data: {
          competitorId,
          status,
          provider,
          topic: topic || null,
          queriesExecuted: Array.isArray(queriesExecuted) ? queriesExecuted : []
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to create research run record.');
    }
  },

  async completeRun(runId, telemetry = {}) {
    if (!runId) return null;
    try {
      const prisma = getPrismaClient();
      return await prisma.researchRun.update({
        where: { id: runId },
        data: {
          status: telemetry.status || 'completed',
          provider: telemetry.provider ?? undefined,
          queriesExecuted: Array.isArray(telemetry.queriesExecuted) ? telemetry.queriesExecuted : undefined,
          completedAt: new Date(),
          sourcesDiscovered: Number(telemetry.sourcesDiscovered || 0),
          unsafeSourcesRejected: Number(telemetry.sourcesRejectedUnsafe || 0),
          sourcesBlockedByRobots: Number(telemetry.sourcesBlockedByRobots || 0),
          pagesAttempted: Number(telemetry.pagesAttempted || 0),
          pagesFetched: Number(telemetry.pagesFetched ?? telemetry.sourcesFetched ?? 0),
          pagesInaccessible: Number(telemetry.pagesInaccessible || 0),
          eventsExtracted: Number(telemetry.extractedCount || 0),
          eventsRejected: Number(telemetry.rejectedInvalidCount || 0),
          duplicatesSkipped: Number(telemetry.skippedDuplicatesCount || 0),
          newEventsIndexed: Number(telemetry.newEventsIndexed || 0),
          diagnosticMetadata: telemetry.diagnosticMetadata ?? null
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to update research run telemetry.');
    }
  },

  async persistDiscoveredSources({ competitorId, researchRunId, sources = [] }) {
    if (!Array.isArray(sources) || sources.length === 0) return [];
    try {
      const prisma = getPrismaClient();
      const savedSources = [];

      await prisma.$transaction(async (tx) => {
        for (const src of sources) {
          if (!src?.url || !isValidHttpUrl(src.url)) continue;
          const normUrl = normalizeUrlForDedupe(src.url);
          let publisherDomain = null;
          try {
            publisherDomain = new URL(src.url).hostname.toLowerCase();
          } catch {
            publisherDomain = null;
          }

          const evidenceQuality = src.accessStatus === 'fetched' ? 'full_page' : 'snippet_only';
          const existing = await tx.researchSource.findUnique({
            where: {
              competitorId_normalizedUrl: {
                competitorId,
                normalizedUrl: normUrl
              }
            }
          });

          if (existing) {
            const incomingRank = getEvidenceRank(evidenceQuality);
            const existingRank = getEvidenceRank(existing.evidenceQuality);
            if (incomingRank > existingRank) {
              const updated = await tx.researchSource.update({
                where: { id: existing.id },
                data: {
                  url: src.url,
                  researchRunId,
                  title: src.title || existing.title,
                  publicationDate: toDateOnlyOrNull(src.publishedDate) || existing.publicationDate,
                  accessStatus: src.accessStatus,
                  evidenceQuality,
                  robotsPolicyStatus: src.robotsStatus || existing.robotsPolicyStatus,
                  retrievedAt: new Date()
                }
              });
              savedSources.push(updated);
            } else {
              savedSources.push(existing);
            }
          } else {
            const created = await tx.researchSource.create({
              data: {
                competitorId,
                researchRunId,
                url: src.url,
                normalizedUrl: normUrl,
                title: src.title || null,
                publisherDomain,
                publicationDate: toDateOnlyOrNull(src.publishedDate),
                accessStatus: src.accessStatus || 'snippet_only',
                evidenceQuality,
                robotsPolicyStatus: src.robotsStatus || null
              }
            });
            savedSources.push(created);
          }
        }
      });

      return savedSources;
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to persist research sources.');
    }
  },

  async listRunsByCompetitor(competitorId, limit = 10) {
    try {
      const prisma = getPrismaClient();
      return await prisma.researchRun.findMany({
        where: { competitorId },
        orderBy: { startedAt: 'desc' },
        take: limit
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to fetch research run history.');
    }
  }
};
