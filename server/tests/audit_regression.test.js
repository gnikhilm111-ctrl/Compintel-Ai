/**
 * CompIntel AI - Production Readiness Audit Regression Tests
 *
 * Verifies fixes for:
 *  1. Strict competitor memory isolation in runCompetitiveAnalysis (zero cross-competitor leak)
 *  2. Safe extractionDiagnostics persistence on upstream Groq fallback during live research
 *  3. Accurate `extraction_failed` status when all extracted candidate events fail validation
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { runCompetitiveAnalysis } from '../src/agents/competitiveIntelligenceAgent.ts';
import { liveResearchService } from '../src/services/liveResearchService.js';
import { getGroqClient } from '../src/services/llmService.js';
import { resetSharedGroqRateLimitCoordinator } from '../src/services/groqRateLimitCoordinator.js';
import { clearLocalMemoryStore, hindsightMemoryService } from '../src/services/hindsightMemoryService.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

describe('Production Readiness Audit Regression Tests', () => {
  const savedEnv = { ...process.env };
  let mockDb;

  before(() => {
    process.env.NODE_ENV = 'test';
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  after(() => {
    uninstallMockPrisma();
    clearLocalMemoryStore();
    process.env = savedEnv;
  });

  beforeEach(() => {
    resetSharedGroqRateLimitCoordinator();
    process.env.NODE_ENV = 'test';
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_MODEL;
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;
    clearLocalMemoryStore();
    mockDb = installMockPrisma({ seedDefaults: true });
  });

  it('1. enforces strict competitor isolation when target competitor has zero events while peers have events', async () => {
    await mockDb.researchSource.create({
      data: {
        id: 'src-nova-only',
        competitorId: 'novastack',
        url: 'https://novastack.example.com/pricing',
        normalizedUrl: 'https://novastack.example.com/pricing',
        accessStatus: 'fetched',
        evidenceQuality: 'full_page'
      }
    });
    await mockDb.competitiveEvent.create({
      data: {
        id: 'evt-nova-only',
        competitorId: 'novastack',
        sourceId: 'src-nova-only',
        title: 'NovaStack launches enterprise pricing tier',
        normalizedTitle: 'novastack launches enterprise pricing tier',
        description: 'NovaStack introduced a new enterprise tier.',
        category: 'Pricing',
        severity: 'HIGH',
        evidenceQuality: 'full_page'
      }
    });

    await hindsightMemoryService.storeEvent({
      id: 'evt-nova-only',
      competitorId: 'novastack',
      competitorName: 'NovaStack',
      title: 'NovaStack launches enterprise pricing tier',
      summary: 'NovaStack introduced a new enterprise tier.',
      category: 'Pricing',
      sourceUrl: 'https://novastack.example.com/pricing'
    });

    const cloudforgeAnalysis = await runCompetitiveAnalysis('What did CloudForge announce recently?', 'cloudforge');
    assert.equal(cloudforgeAnalysis.memoriesUsed.length, 0);
    assert.equal(cloudforgeAnalysis.timelineEvents.length, 0);
    assert.ok(cloudforgeAnalysis.answer.includes('No intelligence data available yet'));
    assert.ok(!cloudforgeAnalysis.answer.includes('NovaStack launches enterprise pricing tier'));
  });

  it('2. persists structured extractionDiagnostics on ResearchRun when Groq extraction falls back with 429', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    const client = getGroqClient();
    const origCreate = client.chat.completions.create;

    try {
      client.chat.completions.create = async () => {
        const err = new Error('Rate limit reached on tokens per minute (TPM). Please try again in 5s.');
        err.status = 429;
        err.headers = { 'retry-after': '5' };
        throw err;
      };

      const res = await liveResearchService.researchCompetitor({
        competitorId: 'novastack',
        provider: {
          name: 'tavily',
          async search({ query }) {
            if (!query.includes('product launch')) return { status: 'ok', results: [] };
            return {
              status: 'ok',
              results: [{
                url: 'https://novastack.example.com/launch',
                title: 'Launch',
                snippet: 'NovaStack launched updates for enterprise customers.',
                provider: 'tavily'
              }]
            };
          }
        },
        robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
        fetchFn: async (url) => ({
          statusCode: 200,
          finalUrl: url,
          contentType: 'text/html',
          body: '<html><head><title>Launch</title></head><body><article><p>NovaStack launched updates for enterprise customers.</p></article></body></html>'
        })
      });

      assert.equal(res.status, 'extraction_failed');
      assert.ok(res.extractionDiagnostics);
      assert.equal(res.extractionDiagnostics.httpStatus, 429);
      assert.equal(res.extractionDiagnostics.errorCategory, 'rate_limit');
      assert.equal(res.extractionDiagnostics.retryAfterMs, 5000);
      assert.equal(res.extractionDiagnostics.parserErrorCategory, 'rate_limit');

      const runs = await mockDb.researchRun.findMany({ where: { competitorId: 'novastack' } });
      assert.equal(runs.length, 1);
      assert.equal(runs[0].status, 'extraction_failed');
      assert.equal(runs[0].diagnosticMetadata.extractionDiagnostics.httpStatus, 429);
      assert.equal(runs[0].diagnosticMetadata.extractionDiagnostics.errorCategory, 'rate_limit');
    } finally {
      client.chat.completions.create = origCreate;
    }
  });

  it('3. reports extraction_failed when all extracted candidate events fail provenance/schema validation', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';

    const res = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider: {
        name: 'tavily',
        async search({ query }) {
          if (!query.includes('product launch')) return { status: 'ok', results: [] };
          return {
            status: 'ok',
            results: [{
              url: 'https://novastack.example.com/release',
              title: 'Release',
              snippet: 'NovaStack published release notes.',
              provider: 'tavily'
            }]
          };
        }
      },
      robotsPolicy: { async canFetch() { return { allowed: true, status: 'allowed' }; } },
      fetchFn: async (url) => ({
        statusCode: 200,
        finalUrl: url,
        contentType: 'text/html',
        body: '<html><head><title>Release</title></head><body><article><p>NovaStack published verified release notes in May 2026.</p></article></body></html>'
      }),
      llmFn: async () => ({
        ok: true,
        provider: 'Groq SDK (openai/gpt-oss-120b)',
        model: 'openai/gpt-oss-120b',
        finishReason: 'stop',
        content: JSON.stringify({
          events: [{
            title: 'Fabricated event from wrong domain',
            category: 'Product',
            description: 'This cites an unlisted URL.',
            sourceUrl: 'https://unlisted-other-domain.example.com/fake',
            evidenceExcerpt: 'This cites an unlisted URL.'
          }]
        })
      })
    });

    assert.equal(res.status, 'extraction_failed');
    assert.equal(res.rejectedInvalidCount, 1);
    assert.equal(res.newEventsIndexed, 0);
    assert.equal(res.extractionDiagnostics.parserErrorCategory, 'all_candidates_rejected');
    assert.ok(res.partialErrors.some((e) => e.status === 'all_candidates_rejected'));
  });
});
