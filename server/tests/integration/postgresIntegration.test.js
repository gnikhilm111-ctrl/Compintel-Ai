/**
 * Real PostgreSQL Integration Test Suite
 *
 * Requires an isolated test database URL via TEST_DATABASE_URL (never runs against dev/prod DB).
 * Usage (Windows PowerShell):
 *   $env:TEST_DATABASE_URL="postgresql://postgres:YOUR_PASSWORD@localhost:5432/compintel_ai_test?schema=public"
 *   npx --workspace=server prisma migrate deploy --schema=prisma/schema.prisma # with DATABASE_URL=$env:TEST_DATABASE_URL
 *   npm run test:pg --workspace=server
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { setPrismaClientForTest } from '../../src/db/prismaClient.js';
import { competitorRepository } from '../../src/repositories/competitorRepository.js';
import { eventRepository } from '../../src/repositories/eventRepository.js';
import { researchRepository } from '../../src/repositories/researchRepository.js';
import { analysisRepository } from '../../src/repositories/analysisRepository.js';
import { strategicRepository } from '../../src/repositories/strategicRepository.js';

const testDbUrl = (process.env.TEST_DATABASE_URL || '').trim();
const prodOrDevUrl = (process.env.DATABASE_URL || '').trim();
const hasIsolatedTestDb =
  (testDbUrl.startsWith('postgresql://') || testDbUrl.startsWith('postgres://')) &&
  testDbUrl !== prodOrDevUrl;

if (!hasIsolatedTestDb) {
  console.warn(
    '[PostgreSQL Integration Tests] Skipped: TEST_DATABASE_URL is not configured or matches DATABASE_URL. ' +
    'Set an isolated TEST_DATABASE_URL and apply Prisma migrations before running npm run test:pg --workspace=server.'
  );
}

describe('Real PostgreSQL Integration Tests', { skip: !hasIsolatedTestDb }, () => {
  let pg;

  async function cleanTables(client) {
    await client.agentExecutionRecord.deleteMany();
    await client.intelligenceAnalysisRun.deleteMany();
    await client.competitiveEvent.deleteMany();
    await client.researchSource.deleteMany();
    await client.researchRun.deleteMany();
    await client.competitor.deleteMany();
  }

  before(async () => {
    pg = new PrismaClient({
      datasources: { db: { url: testDbUrl } }
    });
    await pg.$connect();
    await pg.$queryRaw`SELECT 1`;
    setPrismaClientForTest(pg);
  });

  after(async () => {
    if (pg) {
      await cleanTables(pg).catch(() => {});
      await pg.$disconnect();
    }
    setPrismaClientForTest(null);
  });

  beforeEach(async () => {
    await cleanTables(pg);
  });

  it('creates, retrieves, updates, and deletes competitors cleanly', async () => {
    const created = await competitorRepository.create({
      name: 'Acme Cloud',
      website: 'https://acme-cloud.example',
      industry: 'Infrastructure',
      strategicFocus: ['Edge Compute'],
      techStack: ['PostgreSQL', 'Rust'],
      threatLevel: 'HIGH',
      threatScore: 76
    });

    assert.equal(created.slug, 'acme-cloud');
    const fetched = await competitorRepository.findByIdOrSlug('acme-cloud');
    assert.equal(fetched.name, 'Acme Cloud');

    const updated = await competitorRepository.update(created.id, {
      threatLevel: 'CRITICAL',
      threatScore: 92
    });
    assert.equal(updated.threatLevel, 'CRITICAL');
    assert.equal(updated.threatScore, 92);

    const deleted = await competitorRepository.remove(created.id);
    assert.equal(deleted.id, created.id);
    assert.equal(await competitorRepository.findByIdOrSlug(created.id), null);
  });

  it('persists research runs, research sources, competitive events, and enforces foreign keys', async () => {
    const comp = await competitorRepository.create({
      name: 'Beta Analytics',
      website: 'https://beta-analytics.example'
    });

    // Invalid competitorId must violate PostgreSQL foreign key constraint
    await assert.rejects(
      () => pg.researchRun.create({
        data: {
          competitorId: 'missing-competitor-id',
          status: 'running'
        }
      }),
      (err) => err.code === 'P2003'
    );

    const run = await researchRepository.createRun({
      competitorId: comp.id,
      status: 'running',
      provider: 'tavily',
      topic: 'pricing',
      queriesExecuted: ['Beta Analytics pricing']
    });

    const savedSources = await researchRepository.persistDiscoveredSources({
      competitorId: comp.id,
      researchRunId: run.id,
      sources: [
        {
          url: 'https://beta-analytics.example/pricing?utm_source=test',
          title: 'Beta Pricing Page',
          publishedDate: null,
          accessStatus: 'fetched'
        }
      ]
    });
    assert.equal(savedSources.length, 1);

    const savedEvt = await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: comp.id,
        researchRunId: run.id,
        title: 'Launched Usage-Based Pricing',
        description: 'Added usage tier pricing.',
        category: 'Pricing',
        eventDate: null,
        publicationDate: null,
        evidenceQuality: 'full_page'
      },
      sourceData: {
        url: 'https://beta-analytics.example/pricing',
        title: 'Beta Pricing Page',
        accessStatus: 'fetched',
        evidenceQuality: 'full_page'
      }
    });

    // Null dates must remain null in PostgreSQL
    assert.equal(savedEvt.eventDate, null);
    assert.equal(savedEvt.publicationDate, null);
    assert.equal(savedEvt.date, null);

    await researchRepository.completeRun(run.id, {
      status: 'completed',
      sourcesDiscovered: 1,
      pagesFetched: 1,
      extractedCount: 1,
      newEventsIndexed: 1
    });

    const history = await researchRepository.listRunsByCompetitor(comp.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].status, 'completed');
    assert.equal(history[0].newEventsIndexed, 1);
  });

  it('enforces unique normalizedUrl while allowing legitimate distinct events with identical titles', async () => {
    const comp = await competitorRepository.create({
      name: 'Gamma Systems',
      website: 'https://gamma.example'
    });

    const srcA = await pg.researchSource.create({
      data: {
        competitorId: comp.id,
        url: 'https://gamma.example/blog/q1-pricing',
        normalizedUrl: 'https://gamma.example/blog/q1-pricing',
        accessStatus: 'fetched',
        evidenceQuality: 'full_page'
      }
    });

    // Duplicate (competitorId, normalizedUrl) must reject with P2002
    await assert.rejects(
      () => pg.researchSource.create({
        data: {
          competitorId: comp.id,
          url: 'https://gamma.example/blog/q1-pricing?utm_source=dup',
          normalizedUrl: 'https://gamma.example/blog/q1-pricing',
          accessStatus: 'snippet_only',
          evidenceQuality: 'snippet_only'
        }
      }),
      (err) => err.code === 'P2002'
    );

    const evtJan = await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: comp.id,
        title: 'Pricing Update',
        description: 'January 2026 enterprise tier adjustment.',
        category: 'Pricing',
        eventDate: '2026-01-15',
        evidenceQuality: 'full_page'
      },
      sourceData: {
        url: 'https://gamma.example/blog/q1-pricing',
        accessStatus: 'fetched',
        evidenceQuality: 'full_page'
      }
    });

    const evtJun = await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: comp.id,
        title: 'Pricing Update',
        description: 'June 2026 usage credit pricing announcement.',
        category: 'Pricing',
        eventDate: '2026-06-15',
        evidenceQuality: 'full_page'
      },
      sourceData: {
        url: 'https://gamma.example/blog/q2-pricing',
        accessStatus: 'fetched',
        evidenceQuality: 'full_page'
      }
    });

    assert.notEqual(evtJan.id, evtJun.id);
    const all = await eventRepository.getByCompetitor(comp.id);
    assert.equal(all.length, 2);

    // Same (competitorId, sourceId, normalizedTitle) raw duplicate still enforces uniqueness
    await assert.rejects(
      () => pg.competitiveEvent.create({
        data: {
          competitorId: comp.id,
          sourceId: srcA.id,
          title: 'Pricing Update',
          normalizedTitle: 'pricing update',
          description: 'Duplicate from exact same source.'
        }
      }),
      (err) => err.code === 'P2002'
    );
  });

  it('rolls back failed $transaction writes and retains committed data across disconnect/reconnect', async () => {
    const comp = await competitorRepository.create({
      name: 'Delta DB Corp',
      website: 'https://delta.example'
    });

    await assert.rejects(
      () => pg.$transaction(async (tx) => {
        await tx.researchSource.create({
          data: {
            competitorId: comp.id,
            url: 'https://delta.example/rollback-test',
            normalizedUrl: 'https://delta.example/rollback-test',
            accessStatus: 'fetched',
            evidenceQuality: 'full_page'
          }
        });
        throw new Error('Simulated mid-transaction failure');
      }),
      /Simulated mid-transaction failure/
    );

    const sourcesAfterRollback = await pg.researchSource.findMany({ where: { competitorId: comp.id } });
    assert.equal(sourcesAfterRollback.length, 0);

    // Commit real data, disconnect, reconnect fresh PrismaClient, and verify persistence
    await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: comp.id,
        title: 'Delta v2 Launch',
        description: 'Persisted across reconnect.',
        category: 'Product',
        eventDate: '2026-10-05',
        evidenceQuality: 'full_page'
      },
      sourceData: {
        url: 'https://delta.example/v2',
        accessStatus: 'fetched',
        evidenceQuality: 'full_page'
      }
    });

    await pg.$disconnect();
    pg = new PrismaClient({
      datasources: { db: { url: testDbUrl } }
    });
    await pg.$connect();
    setPrismaClientForTest(pg);

    const persistedProfile = await competitorRepository.getDetailedProfile('delta-db-corp');
    assert.ok(persistedProfile);
    assert.equal(persistedProfile.events.length, 1);
    assert.equal(persistedProfile.events[0].title, 'Delta v2 Launch');
  });

  it('persists IntelligenceAnalysisRun and AgentExecutionRecords preserving prior successes on partial failure', async () => {
    const comp = await competitorRepository.create({
      name: 'Epsilon AI',
      website: 'https://epsilon.example'
    });

    const run = await analysisRepository.createAnalysisRun({
      competitorId: comp.id,
      objective: 'Verify multi-agent run persistence',
      scope: 'full'
    });

    await analysisRepository.recordAgentExecution({
      analysisRunId: run.id,
      competitorId: comp.id,
      agentName: 'EvidenceAnalystAgent',
      executionOrder: 2,
      status: 'completed',
      durationMs: 120,
      structuredOutput: { totalExamined: 0 }
    });

    await analysisRepository.recordAgentExecution({
      analysisRunId: run.id,
      competitorId: comp.id,
      agentName: 'StrategyAgent',
      executionOrder: 4,
      status: 'failed',
      durationMs: 50,
      error: 'Simulated timeout'
    });

    const finalized = await analysisRepository.finalizeAnalysisRun(run.id, {
      status: 'partial',
      warnings: ['StrategyAgent timed out'],
      finalReport: { status: 'partial' }
    });

    assert.equal(finalized.status, 'partial');
    assert.equal(finalized.agentExecutions.length, 2);
    assert.equal(finalized.agentExecutions[0].status, 'completed');
    assert.equal(finalized.agentExecutions[1].status, 'failed');
  });

  it('persists 25+ research sources and strategic artifacts cleanly in short-lived PostgreSQL batch transactions', async () => {
    const comp = await competitorRepository.create({
      name: 'Zeta Batch DB',
      website: 'https://zeta-batch.example'
    });
    const run = await researchRepository.createRun({
      competitorId: comp.id,
      status: 'running',
      provider: 'tavily'
    });

    const sources = Array.from({ length: 25 }, (_, i) => ({
      url: `https://zeta-batch.example/news/item-${i + 1}?utm_source=test`,
      title: `Zeta News ${i + 1}`,
      publishedDate: '2026-08-01',
      accessStatus: i % 2 === 0 ? 'fetched' : 'snippet_only',
      provenanceMetadata: { snippetAvailable: true, snippet: `Snippet ${i + 1}` }
    }));

    const persistedSources = await researchRepository.persistDiscoveredSources({
      competitorId: comp.id,
      researchRunId: run.id,
      sources
    });
    assert.equal(persistedSources.length, 25);

    const analysisRun = await analysisRepository.createAnalysisRun({
      competitorId: comp.id,
      objective: 'Verify batched strategic persistence',
      scope: 'full'
    });

    const strategic = await strategicRepository.saveStrategicArtifactsTx({
      competitorId: comp.id,
      analysisRunId: analysisRun.id,
      movements: [
        { category: 'Product', newState: 'Batch Engine v2', description: 'Released v2', whyItMatters: 'Speed', supportingEventIds: ['e1'], supportingSourceIds: [persistedSources[0].id] }
      ],
      threats: [
        { title: 'Faster Onboarding', rationale: 'Lower setup time', supportingEventIds: ['e1'], supportingSourceIds: [persistedSources[0].id] }
      ]
    });
    assert.equal(strategic.movements.length, 1);
    assert.equal(strategic.threats.length, 1);
  });
});
