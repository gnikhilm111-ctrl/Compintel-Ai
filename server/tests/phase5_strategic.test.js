import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../src/server.js';
import { installMockPrisma, uninstallMockPrisma } from './helpers/mockPrisma.js';
import { clearLocalMemoryStore } from '../src/services/hindsightMemoryService.js';
import { eventRepository } from '../src/repositories/eventRepository.js';
import { researchRepository } from '../src/repositories/researchRepository.js';
import { strategicRepository } from '../src/repositories/strategicRepository.js';
import {
  buildPrioritizedIntelligenceFeed,
  scoreIntelligenceFinding
} from '../src/services/intelligencePrioritizationService.js';
import { alertEngineService } from '../src/services/alertEngineService.js';
import { strategicGapAnalysisService } from '../src/services/strategicGapAnalysisService.js';
import { marketIntelligenceAgent } from '../src/agents/marketIntelligenceAgent.js';
import { intelligenceOrchestrator } from '../src/agents/intelligenceOrchestrator.js';
import { liveResearchService } from '../src/services/liveResearchService.js';

let server;
let baseUrl;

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

describe('Phase 5: Advanced Strategic Intelligence & Decision Support Tests', () => {
  const savedEnv = { ...process.env };
  const adminKey = 'phase5-admin-key-test-12345';

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = adminKey;
    delete process.env.GROQ_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    installMockPrisma({ seedDefaults: true });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    uninstallMockPrisma();
    process.env = savedEnv;
    clearLocalMemoryStore();
  });

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.DISABLE_RATE_LIMIT = 'true';
    process.env.ADMIN_API_KEY = adminKey;
    delete process.env.GROQ_API_KEY;
    delete process.env.HINDSIGHT_API_KEY;
    clearLocalMemoryStore();
    installMockPrisma({ seedDefaults: true });
  });

  it('computes transparent weighted priority scores, notes missing factors, and caps Weak/Unverified evidence at 55', () => {
    const strongHigh = scoreIntelligenceFinding({
      evidenceRating: 'Strong',
      supportingSourceIds: ['src-1', 'src-2'],
      referenceDate: new Date().toISOString().split('T')[0],
      category: 'Pricing',
      text: 'Enterprise Cloud pricing launch',
      strategicFocus: ['Enterprise Cloud'],
      analysisObjective: 'Monitor enterprise pricing',
      impactLabel: 'Critical',
      urgencyLabel: 'Immediate'
    });

    assert.equal(strongHigh.evidenceStrength, 100);
    assert.equal(strongHigh.explainability.corroborated, true);
    assert.equal(strongHigh.explainability.capApplied, null);
    assert.ok(strongHigh.overallPriority >= 85);

    const weakClaim = scoreIntelligenceFinding({
      evidenceRating: 'Weak',
      evidenceQuality: 'snippet_only',
      supportingSourceIds: ['src-weak'],
      referenceDate: null,
      category: 'Pricing',
      text: 'Enterprise Cloud pricing launch',
      impactLabel: 'Critical',
      urgencyLabel: 'Immediate'
    });

    assert.equal(weakClaim.evidenceStrength, 35);
    assert.ok(weakClaim.overallPriority <= 55, 'Weak evidence must be capped at 55 even when labeled Critical/Immediate');
    assert.ok(weakClaim.explainability.capApplied);
    assert.ok(weakClaim.explainability.missingFactors.includes('recencyDate'));

    const missingImpact = scoreIntelligenceFinding({
      evidenceRating: 'Moderate',
      referenceDate: null,
      impactLabel: null,
      urgencyLabel: null
    });
    assert.equal(missingImpact.potentialImpact, null);
    assert.equal(missingImpact.urgency, null);
    assert.equal(missingImpact.recency, null);
    assert.equal(missingImpact.explainability.missingFactors.length, 3);

    const ranked = buildPrioritizedIntelligenceFeed({
      threats: [
        { id: 't-weak', title: 'Weak Threat', priorityScore: weakClaim.overallPriority, priorityBreakdown: weakClaim },
        { id: 't-strong', title: 'Strong Threat', priorityScore: strongHigh.overallPriority, priorityBreakdown: strongHigh }
      ]
    });
    assert.equal(ranked[0].id, 't-strong');
    assert.equal(ranked[1].id, 't-weak');
  });

  it('enforces predictive Insufficient evidence on sparse history and prevents CRITICAL threats from Weak evidence', async () => {
    // 1. Sparse findings (< 2 events) -> explicit Insufficient evidence signal + Weak/Unverified threat capped
    const sparseRes = await marketIntelligenceAgent.execute({
      competitor: { id: 'novastack', name: 'NovaStack', strategicFocus: [] },
      findings: [
        {
          eventId: 'evt-weak-1',
          sourceId: 'src-w1',
          sourceUrl: 'https://example.org/rumor',
          title: 'Pricing Discount Snippet',
          category: 'Pricing',
          description: 'Snippet only pricing mention.',
          eventDate: '2024-01-05',
          publicationDate: '2024-01-05',
          evidenceQuality: 'snippet_only'
        }
      ],
      evidenceAssessment: {
        assessments: [{ eventId: 'evt-weak-1', rating: 'Weak' }]
      },
      analysisObjective: 'Assess pricing threat',
      analysisRunId: 'run-p5-1',
      llmFn: async () => ({
        content: JSON.stringify({
          movements: [
            {
              category: 'Pricing',
              description: 'Older 2024 discount mention.',
              previousState: '',
              newState: 'Pricing Discount Snippet',
              occurrenceDate: '2024-01-05',
              isNewlyDiscoveredOnly: true,
              strategicSignificance: 'Medium',
              whyItMatters: 'Indicates potential discount.',
              supportingEventIds: ['evt-weak-1']
            }
          ],
          threats: [
            {
              title: 'Critical Pricing War',
              signalClassification: 'speculative_risk',
              likelihood: 'High',
              potentialImpact: 'Critical',
              urgency: 'Immediate',
              severity: 'CRITICAL',
              explanation: 'Aggressive LLM tried rating snippet as CRITICAL.',
              supportingEventIds: ['evt-weak-1']
            }
          ],
          opportunities: [
            {
              title: 'Transparent Fixed Tier Gap',
              classification: 'hypothesis',
              rationale: 'Highlight predictable annual pricing.',
              targetSegment: 'Mid-market DevOps',
              feasibility: 'High',
              nextSteps: ['Interview 5 prospects'],
              supportingEventIds: ['evt-weak-1']
            }
          ],
          predictiveSignals: [],
          trends: []
        })
      })
    });

    assert.equal(sparseRes.status, 'completed');
    assert.equal(sparseRes.output.threats[0].severity, 'MEDIUM', 'Weak evidence must downgrade CRITICAL threat severity');
    assert.equal(sparseRes.output.movements[0].isNewlyDiscoveredOnly, true);
    assert.equal(sparseRes.output.predictiveSignals[0].signalStrength, 'Insufficient evidence');
    assert.equal(sparseRes.output.predictiveSignals[0].confidenceLevel, 'Insufficient');
    assert.equal(sparseRes.output.opportunities[0].classification, 'hypothesis');
  });

  it('performs comparative strategic gap analysis marking missing dimensions Unknown / Not Assessed without treating gaps as weakness', async () => {
    await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: 'novastack',
        title: 'NovaStack Usage Billing V2',
        description: 'Launched metered enterprise billing.',
        category: 'Pricing',
        eventDate: '2026-09-01',
        evidenceQuality: 'full_page'
      },
      sourceData: {
        url: 'https://novastack.io/pricing-v2',
        accessStatus: 'fetched',
        evidenceQuality: 'full_page'
      }
    });

    // CloudForge has ZERO persisted events across all 8 dimensions
    const gap = await strategicGapAnalysisService.compareCompetitors({
      subjectCompetitorId: 'novastack',
      comparedCompetitorIds: ['cloudforge']
    });

    assert.equal(gap.dimensions.length, 8);
    const pricingDim = gap.dimensions.find((d) => d.dimensionKey === 'pricing_positioning');
    assert.equal(pricingDim.byCompetitor.novastack.status, 'Limited Evidence');
    assert.equal(pricingDim.byCompetitor.cloudforge.status, 'Unknown / Not Assessed');
    assert.ok(gap.researchGaps.some((g) => g.includes('CloudForge') && g.includes('Pricing & Positioning')));
  });

  it('triggers deduplicated alerts after research runs, blocks CRITICAL on snippet_only, and enforces alert lifecycle transitions', async () => {
    // Run live research with 1 full_page high-signal Pricing event
    const researchOut = await liveResearchService.researchCompetitor({
      competitorId: 'novastack',
      provider: {
        name: 'mock-provider',
        async search() {
          return {
            status: 'ok',
            results: [{
              title: 'NovaStack Cuts Enterprise Price 25%',
              url: 'https://novastack.io/pricing-cut',
              snippet: 'NovaStack lowered enterprise tier price.',
              publishedDate: '2026-09-18'
            }]
          };
        }
      },
      fetchFn: async (url) => {
        if (url.endsWith('/robots.txt')) {
          return { finalUrl: url, statusCode: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /' };
        }
        return {
          finalUrl: url,
          statusCode: 200,
          contentType: 'text/html',
          body: '<html><head><title>Pricing Cut</title></head><body><p>NovaStack lowered enterprise pricing by 25% on 2026-09-18.</p></body></html>'
        };
      },
      llmFn: async () => ({
        content: JSON.stringify([{
          competitorId: 'novastack',
          title: 'NovaStack Cuts Enterprise Price 25%',
          category: 'Pricing',
          description: 'NovaStack lowered enterprise pricing by 25%.',
          eventDate: '2026-09-18',
          sourceUrl: 'https://novastack.io/pricing-cut',
          evidenceExcerpt: 'NovaStack lowered enterprise pricing by 25% on 2026-09-18.',
          severity: 'HIGH'
        }])
      })
    });

    assert.equal(researchOut.newEventsIndexed, 1);
    assert.equal(researchOut.alertsGeneratedCount, 1);

    // Duplicate alert prevention: evaluating the same event again creates 0 duplicates
    const dupCheck = await alertEngineService.evaluateResearchRunEvents({
      competitor: { id: 'novastack', strategicFocus: [] },
      researchRunId: researchOut.researchRunId,
      newEvents: researchOut.newEvents
    });
    assert.equal(dupCheck.length, 0);

    // Verify CRITICAL severity on snippet_only event is downgraded to HIGH
    const snippetAlerts = await alertEngineService.evaluateResearchRunEvents({
      competitor: { id: 'novastack', strategicFocus: [] },
      researchRunId: researchOut.researchRunId,
      newEvents: [{
        id: 'evt-snip-critical',
        title: 'Unconfirmed Snippet Threat',
        description: 'Snippet-only rumor.',
        category: 'Pricing',
        severity: 'CRITICAL',
        evidenceQuality: 'snippet_only'
      }]
    });
    assert.equal(snippetAlerts.length, 1);
    assert.equal(snippetAlerts[0].severity, 'HIGH');

    // Alert API auth & lifecycle transition tests
    const alertId = snippetAlerts[0].id;
    const unauthPatch = await reqJson(`/api/intelligence/alerts/${alertId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'acknowledged' })
    });
    assert.equal(unauthPatch.status, 401);

    const invalidStatus = await reqJson(`/api/intelligence/alerts/${alertId}`, {
      method: 'PATCH',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({ status: 'bogus_state' })
    });
    assert.equal(invalidStatus.status, 400);

    const ackRes = await reqJson(`/api/intelligence/alerts/${alertId}`, {
      method: 'PATCH',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({ status: 'acknowledged', statusNote: 'Reviewing in weekly sync' })
    });
    assert.equal(ackRes.status, 200);
    assert.equal(ackRes.body.data.status, 'acknowledged');

    const resRes = await reqJson(`/api/intelligence/alerts/${alertId}`, {
      method: 'PATCH',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({ status: 'resolved' })
    });
    assert.equal(resRes.status, 200);
    assert.equal(resRes.body.data.status, 'resolved');
  });

  it('persists Phase 5 strategic intelligence through orchestrator and serves overview & gap-analysis APIs', async () => {
    const evt1 = await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: 'novastack',
        title: 'NovaStack Q1 SOC2 Launch',
        description: 'Achieved SOC2 compliance.',
        category: 'Feature',
        eventDate: '2026-02-01',
        evidenceQuality: 'full_page'
      },
      sourceData: { url: 'https://novastack.io/soc2', accessStatus: 'fetched', evidenceQuality: 'full_page' }
    });

    const evt2 = await eventRepository.createOrUpgradeEventWithSourceTx({
      eventData: {
        competitorId: 'novastack',
        title: 'NovaStack Q3 FedRAMP Authorization',
        description: 'Achieved FedRAMP Moderate authorization.',
        category: 'Feature',
        eventDate: '2026-09-12',
        evidenceQuality: 'full_page'
      },
      sourceData: { url: 'https://novastack.io/fedramp', accessStatus: 'fetched', evidenceQuality: 'full_page' }
    });

    const priorRun = await researchRepository.createRun({
      competitorId: 'novastack',
      status: 'running',
      provider: 'mock-provider'
    });
    await researchRepository.completeRun(priorRun.id, { status: 'completed', newEventsIndexed: 2 });

    const out = await intelligenceOrchestrator.analyze(
      {
        competitorId: 'novastack',
        analysisObjective: 'Evaluate government cloud compliance trajectory',
        analysisScope: 'full',
        forceFreshResearch: false,
        comparedCompetitorIds: ['cloudforge']
      },
      {
        evidenceLlmFn: async ({ memoryContext }) => ({
          content: JSON.stringify({
            assessments: memoryContext.map((m) => ({
              eventId: m.eventId,
              rating: 'Strong',
              ratingRationale: 'Direct full-page announcement.'
            })),
            contradictions: [],
            unverifiedFlags: []
          })
        }),
        marketLlmFn: async () => ({
          content: JSON.stringify({
            movements: [{
              category: 'Feature',
              description: 'Progressed from SOC2 to FedRAMP Moderate.',
              previousState: 'SOC2 compliance (2026-02-01)',
              newState: 'FedRAMP Moderate authorization (2026-09-12)',
              occurrenceDate: '2026-09-12',
              isNewlyDiscoveredOnly: false,
              strategicSignificance: 'High',
              whyItMatters: 'Unlocks US public-sector contracts.',
              supportingEventIds: [evt2.id, evt1.id],
              supportingSourceIds: [evt2.sourceId]
            }],
            trends: [{
              title: 'Regulated Enterprise Compliance Momentum',
              patternType: 'product',
              observationStatus: 'observed_trend',
              description: 'Sequential compliance certifications across 2026.',
              supportingEventIds: [evt1.id, evt2.id]
            }],
            opportunities: [{
              title: 'Fast-Track EU Sovereign Cloud Positioning',
              category: 'Market expansion',
              classification: 'observed_gap',
              rationale: 'NovaStack focus is US FedRAMP; EU sovereignty remains open.',
              targetSegment: 'EU regulated enterprises',
              feasibility: 'Medium',
              nextSteps: ['Validate EU buyer demand'],
              supportingEventIds: [evt2.id]
            }],
            threats: [{
              title: 'Public-Sector Deal Displacement',
              category: 'Market expansion',
              signalClassification: 'observed_threat',
              likelihood: 'High',
              potentialImpact: 'High',
              urgency: 'High',
              severity: 'HIGH',
              explanation: 'FedRAMP authorization qualifies NovaStack for federal RFPs.',
              monitoringActions: ['Monitor federal contract awards'],
              responseOptions: ['Accelerate GovCloud partner co-sell'],
              supportingEventIds: [evt2.id]
            }],
            predictiveSignals: [{
              title: 'Sequential Compliance Certification Track',
              description: 'Two compliance milestones within 7 months.',
              signalStrength: 'Emerging pattern',
              observedPattern: 'SOC2 (Feb) -> FedRAMP Moderate (Sep)',
              futureImplication: 'Likely pursuit of FedRAMP High or HIPAA next.',
              timeHorizon: '2-3 quarters',
              confidenceLevel: 'Medium',
              alternativeExplanations: ['Compliance roadmap may stop at FedRAMP Moderate.'],
              monitoringActions: ['Watch trust portal updates'],
              supportingEventIds: [evt1.id, evt2.id]
            }]
          })
        }),
        strategyLlmFn: async () => ({
          content: JSON.stringify({
            strengths: [{ point: 'Verified FedRAMP Moderate compliance.', supportingEventIds: [evt2.id] }],
            weaknesses: [],
            recommendations: [{
              title: 'Launch Sovereign Compliance Battle Card for Regulated Sales',
              category: 'Competitive differentiation',
              businessObjective: 'Defend regulated enterprise pipeline against NovaStack FedRAMP entry.',
              description: 'Provide enterprise reps with verifiable compliance comparison and partner roadmap.',
              action: 'Publish compliance battle card referencing FedRAMP scope limits.',
              rationale: 'Directly counters Public-Sector Deal Displacement threat.',
              expectedBenefit: 'Protects late-stage enterprise evaluations.',
              potentialRisks: ['Deal friction if FedRAMP timeline slips'],
              complexity: 'Low',
              priority: 'HIGH',
              nextSteps: ['Audit EU compliance docs', 'Train enterprise AEs'],
              successIndicators: ['Enterprise win rate in regulated vertical'],
              relatedThreatTitles: ['Public-Sector Deal Displacement'],
              supportingEventIds: [evt2.id],
              assumptions: ['Buyers weigh EU residency alongside US FedRAMP.'],
              limitations: ['No disclosed pricing for NovaStack Gov tier.']
            }]
          })
        }),
        gapLlmFn: async () => ({ content: '{}' })
      }
    );

    assert.equal(out.status, 'completed');
    assert.equal(out.report.movements.length, 1);
    assert.equal(out.report.threats.length, 1);
    assert.equal(out.report.opportunities.length, 1);
    assert.equal(out.report.predictiveSignals.length, 1);
    assert.equal(out.report.strategicRecommendations.length, 1);
    assert.ok(out.report.gapAnalysis);
    assert.ok(out.report.prioritizedFeed.length >= 4);

    // Check overview endpoint
    const overviewRes = await reqJson('/api/intelligence/competitors/novastack/overview');
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.body.data.movements.length, 1);
    assert.equal(overviewRes.body.data.threats.length, 1);
    assert.equal(overviewRes.body.data.opportunities.length, 1);
    assert.equal(overviewRes.body.data.predictiveSignals.length, 1);
    assert.equal(overviewRes.body.data.recommendations.length, 1);
    assert.equal(overviewRes.body.data.gapAnalyses.length, 1);
    assert.ok(overviewRes.body.data.alerts.length >= 1);

    // Check POST /api/intelligence/gap-analysis endpoint auth + valid response
    const unauthGap = await reqJson('/api/intelligence/gap-analysis', {
      method: 'POST',
      body: JSON.stringify({ subjectCompetitorId: 'novastack', comparedCompetitorIds: ['cloudforge'] })
    });
    assert.equal(unauthGap.status, 401);

    const authGap = await reqJson('/api/intelligence/gap-analysis', {
      method: 'POST',
      headers: { 'x-api-key': adminKey },
      body: JSON.stringify({ subjectCompetitorId: 'novastack', comparedCompetitorIds: ['cloudforge'] })
    });
    assert.equal(authGap.status, 200);
    assert.equal(authGap.body.data.dimensions.length, 8);

    // Check unified global dashboard aggregate endpoint (Phase 6)
    const dashRes = await reqJson('/api/intelligence/dashboard');
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.body.data.recentMovements.length, 1);
    assert.equal(dashRes.body.data.recentMovements[0].competitorName, 'NovaStack');
    assert.equal(dashRes.body.data.topThreats.length, 1);
    assert.equal(dashRes.body.data.topOpportunities.length, 1);
    assert.equal(dashRes.body.data.recentAnalyses.length, 1);
    assert.equal(dashRes.body.data.evidenceCoverage.fullPage, 2);
    assert.equal(dashRes.body.data.evidenceCoverage.totalSources, 2);
  });
});
