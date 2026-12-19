/**
 * CompIntel AI - Research Run & Source Repository (PostgreSQL via Prisma)
 */

import {
  getPrismaClient,
  isTransactionClient,
  assertTransactionActive,
  runBatchTransaction,
  wrapDatabaseError
} from '../db/prismaClient.js';
import { normalizeUrlForDedupe } from '../utils/contentExtractor.js';
import { isValidHttpUrl, isValidIsoDate } from '../utils/validation.js';
import { getEvidenceRank } from './eventRepository.js';

function toDateOnlyOrNull(isoStr) {
  if (!isoStr || !isValidIsoDate(String(isoStr))) return null;
  return new Date(`${String(isoStr).trim()}T00:00:00.000Z`);
}

const sourceWriteQueues = new Map();

async function withCompetitorSourceWriteLock(competitorId, fn) {
  const prev = sourceWriteQueues.get(competitorId) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tail = prev.then(() => gate, () => gate);
  sourceWriteQueues.set(competitorId, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (sourceWriteQueues.get(competitorId) === tail) {
      sourceWriteQueues.delete(competitorId);
    }
  }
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

  async persistDiscoveredSources({ competitorId, researchRunId, sources = [], db = null }) {
    if (!Array.isArray(sources) || sources.length === 0) return [];
    try {
      const target = db || getPrismaClient();
      assertTransactionActive(target);

      // 1. Validate, normalize, and deduplicate incoming sources in memory before any DB writes
      const dedupedByNormUrl = new Map();
      for (const src of sources) {
        if (!src?.url || !isValidHttpUrl(src.url)) continue;
        const normUrl = normalizeUrlForDedupe(src.url);
        if (!normUrl) continue;

        let publisherDomain = null;
        try {
          publisherDomain = new URL(src.url).hostname.toLowerCase();
        } catch {
          publisherDomain = null;
        }

        const evidenceQuality = src.accessStatus === 'fetched' ? 'full_page' : 'snippet_only';
        const candidate = {
          url: src.url,
          normUrl,
          title: src.title || null,
          publisherDomain,
          publicationDate: toDateOnlyOrNull(src.publishedDate),
          accessStatus: src.accessStatus || 'snippet_only',
          evidenceQuality,
          robotsPolicyStatus: src.robotsPolicyStatus ?? src.robotsStatus ?? null,
          provenanceMetadata: src.provenanceMetadata ?? null
        };

        const prev = dedupedByNormUrl.get(normUrl);
        if (!prev || getEvidenceRank(candidate.evidenceQuality) >= getEvidenceRank(prev.evidenceQuality)) {
          dedupedByNormUrl.set(normUrl, {
            ...(prev || {}),
            ...candidate,
            title: candidate.title || prev?.title || null,
            publicationDate: candidate.publicationDate || prev?.publicationDate || null,
            robotsPolicyStatus: candidate.robotsPolicyStatus || prev?.robotsPolicyStatus || null,
            provenanceMetadata: candidate.provenanceMetadata ?? prev?.provenanceMetadata ?? null
          });
        }
      }

      const dedupedSources = Array.from(dedupedByNormUrl.values());
      if (dedupedSources.length === 0) return [];
      const normUrls = dedupedSources.map((s) => s.normUrl);

      // Execute write steps under per-competitor in-process serialization when using root PrismaClient,
      // plus cross-process reconciliation so concurrent skipDuplicates never drops a full_page upgrade.
      const executeSourceWritePass = async () => {
        // 2. Single batched read outside interactive transactions to classify inserts vs upgrades
        const existingRows = await target.researchSource.findMany({
          where: {
            competitorId,
            normalizedUrl: { in: normUrls }
          }
        });

        const existingByNormUrl = new Map(existingRows.map((row) => [row.normalizedUrl, row]));
        const toCreate = [];
        const toUpgrade = [];

        for (const src of dedupedSources) {
          const existing = existingByNormUrl.get(src.normUrl);
          if (!existing) {
            toCreate.push({
              competitorId,
              researchRunId,
              url: src.url,
              normalizedUrl: src.normUrl,
              title: src.title,
              publisherDomain: src.publisherDomain,
              publicationDate: src.publicationDate,
              accessStatus: src.accessStatus,
              evidenceQuality: src.evidenceQuality,
              robotsPolicyStatus: src.robotsPolicyStatus,
              ...(src.provenanceMetadata != null ? { provenanceMetadata: src.provenanceMetadata } : {})
            });
          } else if (getEvidenceRank(src.evidenceQuality) > getEvidenceRank(existing.evidenceQuality)) {
            toUpgrade.push({
              id: existing.id,
              data: {
                url: src.url,
                researchRunId,
                title: src.title || existing.title,
                publicationDate: src.publicationDate || existing.publicationDate,
                accessStatus: src.accessStatus,
                evidenceQuality: src.evidenceQuality,
                robotsPolicyStatus: src.robotsPolicyStatus || existing.robotsPolicyStatus,
                retrievedAt: new Date(),
                provenanceMetadata: src.provenanceMetadata ?? existing.provenanceMetadata
              }
            });
          }
        }

        if (toCreate.length === 0 && toUpgrade.length === 0) {
          return existingRows;
        }

        // 3. Atomic short-lived batch transaction (avoids interactive transaction loops & P2028 timeouts)
        const stepFactories = [];
        if (toCreate.length > 0) {
          stepFactories.push((client) =>
            client.researchSource.createMany({
              data: toCreate,
              skipDuplicates: true
            })
          );
        }
        for (const item of toUpgrade) {
          stepFactories.push((client) =>
            client.researchSource.update({
              where: { id: item.id },
              data: item.data
            })
          );
        }
        stepFactories.push((client) =>
          client.researchSource.findMany({
            where: {
              competitorId,
              normalizedUrl: { in: normUrls }
            }
          })
        );

        const batchResults = await runBatchTransaction(stepFactories, { db: target });
        let canonicalRows = batchResults[batchResults.length - 1];
        if (!Array.isArray(canonicalRows)) {
          return existingRows;
        }

        // 4. Cross-process safety: if another worker inserted a weaker snippet_only row between
        // step 2 and createMany({ skipDuplicates: true }), upgrade those rows now so full_page is never lost.
        const canonByUrl = new Map(canonicalRows.map((row) => [row.normalizedUrl, row]));
        const missedUpgrades = [];
        for (const src of dedupedSources) {
          const canon = canonByUrl.get(src.normUrl);
          if (canon && getEvidenceRank(src.evidenceQuality) > getEvidenceRank(canon.evidenceQuality)) {
            missedUpgrades.push({
              id: canon.id,
              data: {
                url: src.url,
                researchRunId,
                title: src.title || canon.title,
                publicationDate: src.publicationDate || canon.publicationDate,
                accessStatus: src.accessStatus,
                evidenceQuality: src.evidenceQuality,
                robotsPolicyStatus: src.robotsPolicyStatus || canon.robotsPolicyStatus,
                retrievedAt: new Date(),
                provenanceMetadata: src.provenanceMetadata ?? canon.provenanceMetadata
              }
            });
          }
        }

        if (missedUpgrades.length > 0) {
          const reconcileSteps = [
            ...missedUpgrades.map((item) => (client) =>
              client.researchSource.update({ where: { id: item.id }, data: item.data })
            ),
            (client) =>
              client.researchSource.findMany({
                where: { competitorId, normalizedUrl: { in: normUrls } }
              })
          ];
          const reconcileResults = await runBatchTransaction(reconcileSteps, { db: target });
          const refreshed = reconcileResults[reconcileResults.length - 1];
          if (Array.isArray(refreshed)) {
            canonicalRows = refreshed;
          }
        }

        return canonicalRows;
      };

      if (isTransactionClient(target)) {
        return await executeSourceWritePass();
      }
      return await withCompetitorSourceWriteLock(competitorId, executeSourceWritePass);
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
