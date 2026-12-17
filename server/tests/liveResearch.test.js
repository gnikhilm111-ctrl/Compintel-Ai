import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { liveResearchService } from '../src/services/liveResearchService.js';
import { eventRepository } from '../src/repositories/eventRepository.js';
import { clearLocalMemoryStore } from '../src/services/hindsightMemoryService.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';

describe('Live Research Service Asynchronous Handling & Resilience', () => {
  const originalEnv = {
    HINDSIGHT_API_KEY: process.env.HINDSIGHT_API_KEY,
    GROQ_API_KEY: process.env.GROQ_API_KEY,
    GROQ_MODEL: process.env.GROQ_MODEL,
    TAVILY_API_KEY: process.env.TAVILY_API_KEY,
    BRAVE_SEARCH_API_KEY: process.env.BRAVE_SEARCH_API_KEY,
    RESEARCH_PROVIDER: process.env.RESEARCH_PROVIDER
  };

  beforeEach(() => {
    delete process.env.HINDSIGHT_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.GROQ_MODEL;
    delete process.env.TAVILY_API_KEY;
    delete process.env.BRAVE_SEARCH_API_KEY;
    delete process.env.RESEARCH_PROVIDER;
    clearLocalMemoryStore();
    installMockPrisma({ seedDefaults: true });
  });

  afterEach(() => {
    uninstallMockPrisma();
    for (const [k, v] of Object.entries(originalEnv)) {
      if (v !== undefined) process.env[k] = v;
      else delete process.env[k];
    }
    clearLocalMemoryStore();
  });

  it('returns 404 error when competitor does not exist', async () => {
    await assert.rejects(
      () => liveResearchService.researchCompetitor({ competitorId: 'non-existent-id' }),
      (err) => err.statusCode === 404 && err.message.includes('not found')
    );
  });

  it('returns honest empty result without fabricating events when no live source is configured', async () => {
    const result = await liveResearchService.researchCompetitor({ competitorId: 'novastack' });
    assert.equal(result.searchedCompetitor, 'NovaStack');
    assert.equal(result.status, 'unconfigured');
    assert.equal(result.rawSignalsCount, 0);
    assert.equal(result.newEventsIndexed, 0);
    assert.deepEqual(result.newEvents, []);
  });

  it('awaits existing event retrieval and handles non-array responses safely', async () => {
    const originalGetByComp = eventRepository.getByCompetitor;
    const { llmService } = await import('../src/services/llmService.js');
    const originalGenerate = llmService.generateCompletion;

    eventRepository.getByCompetitor = async () => null; // Non-array async return
    llmService.generateCompletion = async () => ({
      content: JSON.stringify([
        {
          competitor: 'NovaStack',
          date: '2026-10-01',
          category: 'Product',
          title: 'Async Test Release',
          description: 'Verified async handling when getByCompetitor returns non-array.',
          evidenceExcerpt: 'Verified async handling when getByCompetitor returns non-array.',
          source: 'https://novastack.io/release'
        }
      ]),
      provider: 'MockTest'
    });

    try {
      const result = await liveResearchService.researchCompetitor({
        competitorId: 'novastack',
        signalFetcher: async () => [
          {
            competitor: 'NovaStack',
            date: '2026-10-01',
            category: 'Product',
            title: 'Async Test Release',
            description: 'Verified async handling when getByCompetitor returns non-array.',
            source: 'https://novastack.io/release'
          }
        ]
      });

      assert.equal(result.status, 'completed');
      assert.equal(result.newEventsIndexed, 1);
      assert.ok(result.warning);
    } finally {
      eventRepository.getByCompetitor = originalGetByComp;
      llmService.generateCompletion = originalGenerate;
    }
  });

  it('handles failed event retrieval gracefully without crashing', async () => {
    const originalGetByComp = eventRepository.getByCompetitor;
    const { llmService } = await import('../src/services/llmService.js');
    const originalGenerate = llmService.generateCompletion;

    eventRepository.getByCompetitor = async () => {
      throw new Error('Database connection timed out');
    };
    llmService.generateCompletion = async () => ({
      content: JSON.stringify([
        {
          competitor: 'CloudForge',
          date: '2026-10-02',
          category: 'Feature',
          title: 'Edge Runtime Update',
          description: 'Added edge runtime feature.',
          evidenceExcerpt: 'Added edge runtime feature.',
          source: 'https://cloudforge.dev/edge'
        }
      ]),
      provider: 'MockTest'
    });

    try {
      const result = await liveResearchService.researchCompetitor({
        competitorId: 'cloudforge',
        signalFetcher: async () => [
          { title: 'Signal', description: 'Edge signal from source.', source: 'https://cloudforge.dev/edge' }
        ]
      });
      assert.equal(result.status, 'memory_unavailable');
      assert.equal(result.newEventsIndexed, 0);
      assert.ok(result.message.includes('Could not retrieve existing events'));
    } finally {
      eventRepository.getByCompetitor = originalGetByComp;
      llmService.generateCompletion = originalGenerate;
    }
  });
});
