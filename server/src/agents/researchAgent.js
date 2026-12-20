/**
 * CompIntel AI - Research Agent (Phase 4)
 *
 * Wraps the existing liveResearchService (Tavily/Brave discovery, robots.txt compliance,
 * SSRF-safe page fetching, and PostgreSQL persistence) without creating a duplicate fetcher.
 */

import { liveResearchService } from '../services/liveResearchService.js';
import { eventRepository } from '../repositories/eventRepository.js';
import { logger } from '../utils/logger.js';
import { executeAgentTaskWithRetry } from './agentExecutionHelper.js';
import { buildAgentExecutionResult, deepFreeze, validateResearchFinding } from './schemas.js';

const DEFAULT_STALE_HOURS = 24;

export const researchAgent = {
  async execute({
    competitor,
    existingEvents = [],
    recentResearchRuns = [],
    analysisRunId,
    analysisScope = 'full',
    forceFreshResearch = false,
    researchTopic = '',
    provider = null,
    fetchFn = undefined,
    robotsPolicy = null,
    llmFn = null,
    rateLimitCoordinator = null,
    timeoutMs = 20_000,
    maxRetries = 0
  }) {
    const latestRun = Array.isArray(recentResearchRuns) && recentResearchRuns.length > 0
      ? recentResearchRuns[0]
      : null;
    const latestRunAgeMs = latestRun?.startedAt
      ? Date.now() - new Date(latestRun.startedAt).getTime()
      : Infinity;
    const staleThresholdMs = DEFAULT_STALE_HOURS * 3600 * 1000;

    const shouldRunLiveResearch =
      forceFreshResearch ||
      (analysisScope !== 'evidence_only' &&
        (existingEvents.length === 0 || latestRunAgeMs > staleThresholdMs));

    let researchTelemetry = null;
    let researchRunId = latestRun?.id || null;
    let status = 'skipped';
    let warnings = [];
    let limitations = [];
    let errorMsg = null;
    let durationMs = 0;
    let attemptCount = 1;

    if (shouldRunLiveResearch) {
      const innerResearchTimeoutMs = timeoutMs > 5_000
        ? Math.max(3_000, timeoutMs - 3_000)
        : timeoutMs;

      const exec = await executeAgentTaskWithRetry({
        agentName: 'ResearchAgent',
        timeoutMs,
        maxRetries,
        taskFn: async ({ signal }) => liveResearchService.researchCompetitor({
          competitorId: competitor.id,
          topic: researchTopic,
          provider,
          totalTimeoutMs: innerResearchTimeoutMs,
          ...(fetchFn ? { fetchFn } : {}),
          ...(robotsPolicy ? { robotsPolicy } : {}),
          ...(llmFn ? { llmFn } : {}),
          ...(rateLimitCoordinator ? { rateLimitCoordinator } : {}),
          signal
        })
      });

      durationMs = exec.durationMs;
      attemptCount = exec.attemptCount;

      if (!exec.ok) {
        status = exec.timedOut ? 'timed_out' : 'failed';
        errorMsg = exec.error;
        warnings.push(`Live research failed (${exec.error}); proceeding with persisted competitor evidence if available.`);
        logger.warn('[ResearchAgent] Live research did not complete within budget.', {
          competitorId: competitor.id,
          analysisRunId,
          status,
          durationMs,
          attemptCount,
          timeoutMs,
          error: errorMsg
        });
      } else {
        researchTelemetry = exec.value;
        researchRunId = researchTelemetry?.researchRunId || researchRunId;

        if (researchTelemetry.status === 'unconfigured') {
          status = 'partial';
          warnings.push(researchTelemetry.message || 'Search provider unconfigured; using persisted PostgreSQL events.');
          limitations.push('No live web search provider configured (TAVILY_API_KEY / BRAVE_SEARCH_API_KEY missing).');
        } else if (researchTelemetry.status === 'llm_unconfigured') {
          status = 'partial';
          warnings.push(researchTelemetry.message || 'GROQ_API_KEY unconfigured for extraction; retrieved source metadata saved.');
          limitations.push('AI extraction skipped because GROQ_API_KEY is not configured.');
        } else if (
          researchTelemetry.status === 'completed' ||
          researchTelemetry.status === 'partial' ||
          researchTelemetry.status === 'empty'
        ) {
          status = researchTelemetry.status === 'partial' ? 'partial' : 'completed';
          if (researchTelemetry.sourcesBlockedByRobots > 0) {
            limitations.push(`${researchTelemetry.sourcesBlockedByRobots} discovered source(s) blocked by robots.txt policy.`);
          }
          if (researchTelemetry.pagesInaccessible > 0) {
            limitations.push(`${researchTelemetry.pagesInaccessible} source page(s) were inaccessible.`);
          }
        } else {
          status = 'partial';
          warnings.push(researchTelemetry.message || `Research finished with status '${researchTelemetry.status}'.`);
        }
      }
    } else {
      limitations.push(
        analysisScope === 'evidence_only'
          ? 'Fresh web research skipped (analysisScope=evidence_only); using persisted evidence.'
          : 'Recent persisted evidence exists; skipped redundant live research scan.'
      );
    }

    // Always reload canonical events from PostgreSQL after research attempt
    const canonicalEvents = await eventRepository.getByCompetitor(competitor.id);
    const findings = [];
    const supportingEventIds = [];
    const supportingSourceIds = [];
    const evidenceReferences = [];

    for (const evt of canonicalEvents) {
      const checked = validateResearchFinding(evt);
      if (!checked.valid) continue;
      findings.push(checked.data);
      supportingEventIds.push(checked.data.eventId);
      if (checked.data.sourceId) supportingSourceIds.push(checked.data.sourceId);
      evidenceReferences.push({
        eventId: checked.data.eventId,
        sourceId: checked.data.sourceId,
        sourceUrl: checked.data.sourceUrl,
        title: checked.data.title,
        date: checked.data.eventDate || checked.data.publicationDate || null,
        dateType: checked.data.dateType,
        evidenceQuality: checked.data.evidenceQuality
      });
    }

    logger.info('[ResearchAgent] Completed execution.', {
      competitorId: competitor.id,
      analysisRunId,
      researchRunId,
      status,
      durationMs,
      attemptCount,
      findingsCount: findings.length,
      stageTimingsMs: researchTelemetry?.stageTimingsMs || null
    });

    return buildAgentExecutionResult({
      agentName: 'ResearchAgent',
      status,
      competitorId: competitor.id,
      analysisRunId,
      researchRunId,
      durationMs,
      attemptCount,
      supportingEventIds,
      supportingSourceIds,
      evidenceReferences,
      limitations,
      warnings,
      error: errorMsg,
      output: deepFreeze({
        executedLiveResearch: shouldRunLiveResearch,
        findingsCount: findings.length,
        findings,
        researchTelemetry: researchTelemetry
          ? {
              researchRunId: researchTelemetry.researchRunId || null,
              status: researchTelemetry.status,
              provider: researchTelemetry.provider,
              sourcesDiscovered: researchTelemetry.sourcesDiscovered ?? 0,
              sourcesBlockedByRobots: researchTelemetry.sourcesBlockedByRobots ?? 0,
              pagesFetched: researchTelemetry.pagesFetched ?? 0,
              pagesInaccessible: researchTelemetry.pagesInaccessible ?? 0,
              newEventsIndexed: researchTelemetry.newEventsIndexed ?? 0,
              skippedDuplicatesCount: researchTelemetry.skippedDuplicatesCount ?? 0,
              stageTimingsMs: researchTelemetry.stageTimingsMs || null
            }
          : null
      })
    });
  }
};
