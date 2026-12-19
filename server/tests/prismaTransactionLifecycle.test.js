import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../src/server.js';
import { clearAllSessions } from '../src/middleware/security.js';
import {
  setPrismaClientForTest,
  getPrismaClient,
  isTransactionClient,
  runInTransaction,
  runBatchTransaction,
  createGuardedTransactionClient,
  TransactionLifecycleError,
  wrapDatabaseError
} from '../src/db/prismaClient.js';
import { researchRepository } from '../src/repositories/researchRepository.js';
import { eventRepository } from '../src/repositories/eventRepository.js';
import { strategicRepository } from '../src/repositories/strategicRepository.js';
import { competitorRepository } from '../src/repositories/competitorRepository.js';
import { liveResearchService } from '../src/services/liveResearchService.js';
import { createTavilyProvider } from '../src/services/researchProviderService.js';
import { createMockPrismaClient, uninstallMockPrisma } from './helpers/mockPrisma.js';

let server;
let baseUrl;
let mockDb;

async function reqJson(urlPath, options = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { status: res.status, headers: res.headers, body };
}

describe('Prisma Transaction Lifecycle & Research Persistence Regression Tests', () => {
  const savedEnv = { ...process.env };
  const adminKey = 'tx-lifecycle-test-admin-key-012345';

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = adminKey;
    delete process.env.GROQ_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    uninstallMockPrisma();
    clearAllSessions();
    process.env = savedEnv;
  });

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = adminKey;
    delete process.env.GROQ_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;
    clearAllSessions();
    mockDb = createMockPrismaClient({ seedDefaults: true });
    setPrismaClientForTest(mockDb);
  });

  it('distinguishes root PrismaClient from transaction client and prevents nested transactions', async () => {
    const root = getPrismaClient();
    assert.equal(isTransactionClient(root), false);

    let capturedTx = null;
    await runInTransaction(async (tx) => {
      capturedTx = tx;
      assert.equal(isTransactionClient(tx), true);
      assert.equal(typeof tx.$transaction, 'undefined');

      // Reusing tx inside runInTransaction or repository must NOT nest $transaction
      await runInTransaction(async (innerTx) => {
        assert.equal(innerTx, tx);
        const comp = await innerTx.competitor.findFirst({ where: { id: 'novastack' } });
        assert.equal(comp.id, 'novastack');
      }, { db: tx });
    });

    // Using tx after callback completion must fail cleanly with TransactionLifecycleError
    await assert.rejects(
      () => capturedTx.researchSource.findUnique({ where: { id: 'any' } }),
      (err) => err instanceof TransactionLifecycleError && err.code === 'TRANSACTION_CLOSED'
    );
  });

  it('protects against expired transaction clients when timeout elapses', async () => {
    const fakeRawTx = {
      researchSource: {
        findUnique: async () => null
      }
    };
    const { tx } = createGuardedTransactionClient(fakeRawTx, { timeoutMs: 25 });
    assert.equal(isTransactionClient(tx), true);

    await new Promise((r) => setTimeout(r, 45));

    await assert.rejects(
      () => tx.researchSource.findUnique({ where: { id: 'src-1' } }),
      (err) => err instanceof TransactionLifecycleError && /expired/i.test(err.message)
    );
  });

  it('executes Tavily search & page fetch completely before opening DB write transactions on POST /api/intelligence/analyze', async () => {
    const comp = await competitorRepository.create({
      name: 'Amul',
      website: 'https://amul.com',
      industry: 'Dairy & FMCG'
    });

    const timeline = [];
    const origTx = mockDb.$transaction.bind(mockDb);
    mockDb.$transaction = async (...args) => {
      timeline.push('db_transaction_start');
      try {
        return await origTx(...args);
      } finally {
        timeline.push('db_transaction_end');
      }
    };

    process.env.TAVILY_API_KEY = 'tvly-test-key-12345';
    const tavilyFetch = async (url) => {
      if (url === 'https://api.tavily.com/search') {
        timeline.push('tavily_http_request');
        return {
          statusCode: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            results: [
              {
                title: 'Amul Expands Cold Chain Distribution',
                url: 'https://amul.com/news/cold-chain-2026',
                content: 'Amul announced new regional cold-chain hubs across India in May 2026.',
                published_date: '2026-05-10'
              },
              {
                title: 'Amul Launches High-Protein Dairy Line',
                url: 'https://amul.com/products/protein-range?utm_source=tavily',
                content: 'Amul introduced a high-protein dairy beverage portfolio.',
                published_date: '2026-06-01'
              }
            ]
          })
        };
      }
      if (url === 'https://amul.com/robots.txt') {
        timeline.push('robots_http_request');
        return { finalUrl: url, statusCode: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /' };
      }
      timeline.push('page_http_request');
      return {
        finalUrl: url,
        statusCode: 200,
        contentType: 'text/html',
        body: '<html><head><title>Amul Official News</title></head><body><p>Amul announced expanded distribution and high-protein dairy products in 2026.</p></body></html>'
      };
    };

    const tavilyProvider = createTavilyProvider({ fetchFn: tavilyFetch });

    // Exercise liveResearchService with Tavily HTTP + page fetch + LLM extraction + persistence
    const researchRes = await liveResearchService.researchCompetitor({
      competitorId: comp.id,
      provider: tavilyProvider,
      fetchFn: tavilyFetch,
      llmFn: async () => {
        timeline.push('groq_llm_request');
        return {
          content: JSON.stringify([
            {
              competitorId: comp.id,
              title: 'Amul Expanded Cold Chain Hubs',
              category: 'Strategy',
              description: 'Amul announced regional cold-chain hubs across India.',
              eventDate: '2026-05-10',
              publicationDate: '2026-05-10',
              sourceUrl: 'https://amul.com/news/cold-chain-2026',
              evidenceExcerpt: 'Amul announced new regional cold-chain hubs across India in May 2026.',
              strategicImplications: 'Strengthens national distribution reach.',
              severity: 'HIGH'
            }
          ])
        };
      }
    });

    assert.equal(researchRes.status, 'completed');
    assert.equal(researchRes.sourcesDiscovered, 2);
    assert.equal(researchRes.newEventsIndexed, 1);

    // Assert NO external HTTP or LLM call happened between any db_transaction_start and db_transaction_end
    let insideTx = false;
    for (const marker of timeline) {
      if (marker === 'db_transaction_start') insideTx = true;
      else if (marker === 'db_transaction_end') insideTx = false;
      else {
        assert.equal(insideTx, false, `External call '${marker}' must never execute inside a DB transaction`);
      }
    }

    // Verify competitor & research-run relationships persisted cleanly
    const persistedSources = await mockDb.researchSource.findMany({ where: { competitorId: comp.id } });
    assert.equal(persistedSources.length, 2);
    for (const src of persistedSources) {
      assert.equal(src.competitorId, comp.id);
      assert.equal(src.researchRunId, researchRes.researchRunId);
    }

    const persistedEvents = await eventRepository.getByCompetitor(comp.id);
    assert.equal(persistedEvents.length, 1);
    assert.equal(persistedEvents[0].competitorId, comp.id);
    assert.equal(persistedEvents[0].researchRunId, researchRes.researchRunId);
    assert.ok(persistedEvents[0].sourceId);

    // Verify POST /api/intelligence/analyze completes cleanly against Amul using persisted evidence
    const analyzeRes = await reqJson('/api/intelligence/analyze', {
      method: 'POST',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({
        competitorId: comp.id,
        analysisObjective: 'Analyze Amul strategic movements and distribution expansion',
        analysisScope: 'full',
        forceFreshResearch: false
      })
    });
    assert.equal(analyzeRes.status, 200);
    assert.equal(analyzeRes.body.success, true);
    assert.ok(analyzeRes.body.data.analysisRunId);
  });

  it('persists 25+ research sources under simulated WAN latency without hitting Prisma interactive transaction timeout', async () => {
    const comp = await competitorRepository.create({
      name: 'LatencyCheck Corp',
      website: 'https://latencycheck.example'
    });
    const run = await researchRepository.createRun({
      competitorId: comp.id,
      status: 'running',
      provider: 'tavily'
    });

    // Simulate 250ms network latency per DB round-trip inside interactive $transaction
    // Under the old 50-query interactive loop this would exceed 12,500ms and fail with P2028 (>5000ms).
    let interactiveFindUniqueCount = 0;
    const origSource = mockDb.researchSource;
    const origFindUnique = origSource.findUnique.bind(origSource);
    origSource.findUnique = async (...args) => {
      interactiveFindUniqueCount += 1;
      await new Promise((r) => setTimeout(r, 250));
      return origFindUnique(...args);
    };

    const sources = Array.from({ length: 25 }, (_, i) => ({
      url: `https://latencycheck.example/articles/release-${i + 1}?utm_source=test`,
      title: `Release ${i + 1}`,
      publishedDate: '2026-07-01',
      accessStatus: i % 2 === 0 ? 'fetched' : 'snippet_only',
      robotsStatus: null,
      provenanceMetadata: { snippetAvailable: true, snippet: `Snippet ${i + 1}` }
    }));

    const started = Date.now();
    const persisted = await researchRepository.persistDiscoveredSources({
      competitorId: comp.id,
      researchRunId: run.id,
      sources
    });
    const elapsedMs = Date.now() - started;

    assert.equal(persisted.length, 25);
    assert.equal(interactiveFindUniqueCount, 0, 'persistDiscoveredSources must batch via findMany + createMany rather than looping findUnique');
    assert.ok(elapsedMs < 2000, `Expected batched source persistence <2000ms, got ${elapsedMs}ms`);
  });

  it('deduplicates duplicate source URLs and never downgrades full_page evidence with snippet_only', async () => {
    const comp = await competitorRepository.create({
      name: 'Dedupe Corp',
      website: 'https://dedupe.example'
    });
    const run1 = await researchRepository.createRun({ competitorId: comp.id, status: 'running' });

    // Input array itself contains duplicate normalized URLs with mixed quality
    const saved1 = await researchRepository.persistDiscoveredSources({
      competitorId: comp.id,
      researchRunId: run1.id,
      sources: [
        { url: 'https://dedupe.example/pricing?utm_medium=social', title: 'Snippet Pricing', accessStatus: 'snippet_only' },
        { url: 'https://dedupe.example/pricing', title: 'Full Pricing', accessStatus: 'fetched' }
      ]
    });
    assert.equal(saved1.length, 1);
    assert.equal(saved1[0].evidenceQuality, 'full_page');
    assert.equal(saved1[0].title, 'Full Pricing');

    // Subsequent run returning weaker snippet_only must NOT downgrade existing full_page
    const run2 = await researchRepository.createRun({ competitorId: comp.id, status: 'running' });
    const saved2 = await researchRepository.persistDiscoveredSources({
      competitorId: comp.id,
      researchRunId: run2.id,
      sources: [
        { url: 'https://dedupe.example/pricing?utm_campaign=search', title: 'Weaker Snippet', accessStatus: 'snippet_only' }
      ]
    });
    assert.equal(saved2.length, 1);
    assert.equal(saved2[0].evidenceQuality, 'full_page');
    assert.equal(saved2[0].title, 'Full Pricing');
  });

  it('rolls back atomically when a batch or interactive transaction write fails mid-flight', async () => {
    const comp = await competitorRepository.create({
      name: 'Rollback Corp',
      website: 'https://rollback.example'
    });

    // 1. Batch transaction rollback on persistDiscoveredSources
    const run1 = await researchRepository.createRun({ competitorId: comp.id, status: 'running' });
    await researchRepository.persistDiscoveredSources({
      competitorId: comp.id,
      researchRunId: run1.id,
      sources: [{ url: 'https://rollback.example/existing', title: 'Existing', accessStatus: 'snippet_only' }]
    });

    const origUpdate = mockDb.researchSource.update.bind(mockDb.researchSource);
    mockDb.researchSource.update = async () => {
      throw new Error('Injected batch write failure');
    };

    await assert.rejects(
      () => researchRepository.persistDiscoveredSources({
        competitorId: comp.id,
        researchRunId: run1.id,
        sources: [
          { url: 'https://rollback.example/new-should-rollback', title: 'New Source', accessStatus: 'fetched' },
          { url: 'https://rollback.example/existing', title: 'Upgrade Triggers Rollback', accessStatus: 'fetched' }
        ]
      }),
      /Failed to persist research sources/
    );

    mockDb.researchSource.update = origUpdate;

    // Neither the new source nor the upgrade should have persisted after rollback
    const allSources = await mockDb.researchSource.findMany({ where: { competitorId: comp.id } });
    assert.equal(allSources.length, 1);
    assert.equal(allSources[0].evidenceQuality, 'snippet_only');

    // 2. Interactive transaction rollback on createOrUpgradeEventWithSourceTx
    const origEventCreate = mockDb.competitiveEvent.create.bind(mockDb.competitiveEvent);
    mockDb.competitiveEvent.create = async () => {
      throw new Error('Injected event write failure');
    };

    await assert.rejects(
      () => eventRepository.createOrUpgradeEventWithSourceTx({
        eventData: {
          competitorId: comp.id,
          title: 'Should Rollback Event',
          description: 'Failure mid-transaction should rollback newly created ResearchSource too.',
          category: 'Product',
          evidenceQuality: 'full_page'
        },
        sourceData: {
          url: 'https://rollback.example/event-source',
          title: 'Event Source',
          accessStatus: 'fetched',
          evidenceQuality: 'full_page'
        }
      }),
      /Failed to store competitive event/
    );

    mockDb.competitiveEvent.create = origEventCreate;
    const sourcesAfterEventRollback = await mockDb.researchSource.findMany({ where: { competitorId: comp.id } });
    assert.equal(sourcesAfterEventRollback.length, 1, 'Source created inside failed event tx must roll back');
  });

  it('handles concurrent research source and strategic artifact persistence safely without P2002 or closed-tx errors', async () => {
    const compA = await competitorRepository.create({ name: 'Concurrent Alpha', website: 'https://alpha.example' });
    const compB = await competitorRepository.create({ name: 'Concurrent Beta', website: 'https://beta.example' });
    const runA1 = await researchRepository.createRun({ competitorId: compA.id, status: 'running' });
    const runA2 = await researchRepository.createRun({ competitorId: compA.id, status: 'running' });
    const runB = await researchRepository.createRun({ competitorId: compB.id, status: 'running' });

    const sharedSourcesA = [
      { url: 'https://alpha.example/news/1', title: 'Alpha News 1', accessStatus: 'snippet_only' },
      { url: 'https://alpha.example/news/2', title: 'Alpha News 2', accessStatus: 'fetched' }
    ];
    const sourcesB = [
      { url: 'https://beta.example/news/1', title: 'Beta News 1', accessStatus: 'fetched' }
    ];

    const [resA1, resA2, resB] = await Promise.all([
      researchRepository.persistDiscoveredSources({ competitorId: compA.id, researchRunId: runA1.id, sources: sharedSourcesA }),
      researchRepository.persistDiscoveredSources({ competitorId: compA.id, researchRunId: runA2.id, sources: sharedSourcesA }),
      researchRepository.persistDiscoveredSources({ competitorId: compB.id, researchRunId: runB.id, sources: sourcesB })
    ]);

    assert.equal(resA1.length, 2);
    assert.equal(resA2.length, 2);
    assert.equal(resB.length, 1);

    const alphaStored = await mockDb.researchSource.findMany({ where: { competitorId: compA.id } });
    const betaStored = await mockDb.researchSource.findMany({ where: { competitorId: compB.id } });
    assert.equal(alphaStored.length, 2);
    assert.equal(betaStored.length, 1);

    // Concurrent strategic artifact persistence across competitors & repeated batch runs
    const [stratA, stratB] = await Promise.all([
      strategicRepository.saveStrategicArtifactsTx({
        competitorId: compA.id,
        analysisRunId: 'analysis-a',
        movements: [{ category: 'Product', newState: 'API v2', description: 'Launched API v2', whyItMatters: 'Faster onboarding', supportingEventIds: ['e1'], supportingSourceIds: ['s1'] }],
        threats: [{ title: 'Developer Lock-In', rationale: 'SDK adoption', supportingEventIds: ['e1'], supportingSourceIds: ['s1'] }],
        opportunities: [{ title: 'Enterprise Tier', rationale: 'Up-market gap', supportingEventIds: ['e1'], supportingSourceIds: ['s1'] }],
        predictiveSignals: [{ title: 'Platform Shift', description: 'SDK expansion', observedPattern: 'More SDKs', futureImplication: 'Ecosystem growth', supportingEventIds: ['e1'], supportingSourceIds: ['s1'] }],
        recommendations: [{ title: 'Open SDK Docs', action: 'Publish guides', rationale: 'Reduce friction', supportingEventIds: ['e1'], supportingSourceIds: ['s1'] }]
      }),
      strategicRepository.saveStrategicArtifactsTx({
        competitorId: compB.id,
        analysisRunId: 'analysis-b',
        movements: [{ category: 'Pricing', newState: 'Usage Billing', description: 'Switched to usage billing', whyItMatters: 'Lower entry barrier', supportingEventIds: ['e2'], supportingSourceIds: ['s2'] }]
      })
    ]);

    assert.equal(stratA.movements.length, 1);
    assert.equal(stratA.threats.length, 1);
    assert.equal(stratA.opportunities.length, 1);
    assert.equal(stratA.predictiveSignals.length, 1);
    assert.equal(stratA.recommendations.length, 1);
    assert.equal(stratB.movements.length, 1);
  });

  it('prevents runBatchTransaction from rejecting when called inside an existing transaction client', async () => {
    await runInTransaction(async (tx) => {
      const results = await runBatchTransaction([
        (db) => db.competitor.findFirst({ where: { id: 'novastack' } }),
        (db) => db.competitor.findFirst({ where: { id: 'cloudforge' } })
      ], { db: tx });
      assert.equal(results.length, 2);
      assert.equal(results[0].id, 'novastack');
      assert.equal(results[1].id, 'cloudforge');
    });
  });

  it('preserves original Prisma P2028 error metadata and cause while redacting credentials', () => {
    const rawP2028 = new Error(
      'Invalid `prisma.researchSource.findUnique()` invocation on postgresql://user:supersecret@db.example:5432/postgres: Transaction API error: Transaction not found.'
    );
    rawP2028.code = 'P2028';
    rawP2028.meta = { modelName: 'ResearchSource' };

    const wrapped = wrapDatabaseError(rawP2028, 'Failed to persist research sources.');
    assert.equal(wrapped.code, 'P2028');
    assert.equal(wrapped.prismaCode, 'P2028');
    assert.deepEqual(wrapped.prismaMeta, { modelName: 'ResearchSource' });
    assert.equal(wrapped.cause, rawP2028);
    assert.match(wrapped.message, /P2028/);
    assert.match(wrapped.message, /Transaction not found/);
    assert.ok(!wrapped.message.includes('supersecret'), 'Wrapped error message must redact DB password');
    assert.ok(!String(wrapped.originalMessage || '').includes('supersecret'));
  });

  it('reconciles cross-process skipDuplicates races in persistDiscoveredSources without losing full_page upgrades', async () => {
    const comp = await competitorRepository.create({ name: 'CrossProcess Source Co', website: 'https://cp-src.example' });
    const run = await researchRepository.createRun({ competitorId: comp.id, status: 'running' });

    // Simulate another worker inserting a weaker snippet_only row AFTER initial findMany sees []
    // and BEFORE our createMany({ skipDuplicates: true }) executes.
    const origCreateMany = mockDb.researchSource.createMany.bind(mockDb.researchSource);
    let injectedConcurrentInsert = false;
    mockDb.researchSource.createMany = async (args) => {
      if (!injectedConcurrentInsert) {
        injectedConcurrentInsert = true;
        await mockDb.researchSource.create({
          data: {
            competitorId: comp.id,
            url: 'https://cp-src.example/launch',
            normalizedUrl: 'https://cp-src.example/launch',
            title: 'Weak Concurrent Snippet',
            accessStatus: 'snippet_only',
            evidenceQuality: 'snippet_only'
          }
        });
      }
      return origCreateMany(args);
    };

    const persisted = await researchRepository.persistDiscoveredSources({
      competitorId: comp.id,
      researchRunId: run.id,
      sources: [
        {
          url: 'https://cp-src.example/launch',
          title: 'Full Page Launch Article',
          accessStatus: 'fetched',
          provenanceMetadata: { snippetAvailable: true, snippet: 'Launch details snippet' }
        }
      ]
    });

    mockDb.researchSource.createMany = origCreateMany;
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].evidenceQuality, 'full_page');
    assert.equal(persisted[0].title, 'Full Page Launch Article');
    assert.deepEqual(persisted[0].provenanceMetadata, { snippetAvailable: true, snippet: 'Launch details snippet' });
  });

  it('merges supporting evidence and avoids overwriting newer strategic artifacts under concurrent writes', async () => {
    const comp = await competitorRepository.create({ name: 'CrossProcess Strategic Co', website: 'https://cp-strat.example' });

    // Initial strategic artifact saved by run-1
    await strategicRepository.saveStrategicArtifactsTx({
      competitorId: comp.id,
      analysisRunId: 'run-1',
      threats: [
        {
          title: 'Concurrent Threat',
          rationale: 'Initial rationale',
          supportingEventIds: ['evt-1'],
          supportingSourceIds: ['src-1'],
          priorityScore: 55
        }
      ]
    });

    // Simulate another worker updating the row (changing updatedAt and adding evt-2 + higher score)
    // right before our update executes -> triggers P2025 optimistic lock retry & concurrent merge.
    const origUpdate = mockDb.threatAssessment.update.bind(mockDb.threatAssessment);
    let injectedConcurrentUpdate = false;
    mockDb.threatAssessment.update = async (args) => {
      if (!injectedConcurrentUpdate) {
        injectedConcurrentUpdate = true;
        const current = await mockDb.threatAssessment.findUnique({ where: { id: args.where.id } });
        await origUpdate({
          where: { id: current.id },
          data: {
            analysisRunId: 'run-newer-winner',
            supportingEventIds: ['evt-1', 'evt-2'],
            supportingSourceIds: ['src-1', 'src-2'],
            priorityScore: 88
          }
        });
      }
      return origUpdate(args);
    };

    const res = await strategicRepository.saveStrategicArtifactsTx({
      competitorId: comp.id,
      analysisRunId: 'run-lagging',
      threats: [
        {
          title: 'Concurrent Threat',
          rationale: 'Lagging rationale should not overwrite newer winner on retry',
          supportingEventIds: ['evt-3'],
          supportingSourceIds: ['src-3'],
          priorityScore: 40
        }
      ]
    });

    mockDb.threatAssessment.update = origUpdate;
    assert.equal(res.threats.length, 1);
    assert.deepEqual(res.threats[0].supportingEventIds, ['evt-1', 'evt-2', 'evt-3']);
    assert.deepEqual(res.threats[0].supportingSourceIds, ['src-1', 'src-2', 'src-3']);
    assert.equal(res.threats[0].analysisRunId, 'run-newer-winner');
    assert.equal(res.threats[0].priorityScore, 88);
  });
});
