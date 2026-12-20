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
    const REUSABLE_RUN_STATUSES = new Set(['completed', 'partial', 'empty']);
    const latestReusableRun = Array.isArray(recentResearchRuns)
      ? recentResearchRuns.find((r) => r && REUSABLE_RUN_STATUSES.has(r.status)) || null
      : null;
    const collectedAnchor = latestReusableRun?.completedAt || latestReusableRun?.startedAt || null;
    const latestRunAgeMs = collectedAnchor
      ? Date.now() - new Date(collectedAnchor).getTime()
      : Infinity;
    const staleThresholdMs = DEFAULT_STALE_HOURS * 3600 * 1000;

    const shouldRunLiveResearch =
      Boolean(forceFreshResearch) ||
      (analysisScope !== 'evidence_only' &&
        (existingEvents.length === 0 || latestRunAgeMs > staleThresholdMs));

    const newestExistingTs = existingEvents.reduce((latest, e) => {
      const candidate = e?.updatedAt || e?.createdAt || null;
      if (!candidate) return latest;
      const ms = new Date(candidate).getTime();
      return Number.isFinite(ms) && ms > latest ? ms : latest;
    }, 0);
    const originalCollectedAt = collectedAnchor
      ? new Date(collectedAnchor).toISOString()
      : (newestExistingTs > 0 ? new Date(newestExistingTs).toISOString() : null);

    let researchTelemetry = null;
    let researchRunId = latestReusableRun?.id || null;
    let status = 'skipped';
    let executionMode = shouldRunLiveResearch
      ? (forceFreshResearch ? 'force_fresh' : 'fresh_stale_or_empty')
      : (analysisScope === 'evidence_only' ? 'evidence_only' : 'reused_evidence');
    let reusedEvidence = null;
    let freshResearchAttempted = Boolean(shouldRunLiveResearch);
    let freshResearchSucceeded = null;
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
        freshResearchSucceeded = false;
        errorMsg = exec.error;
        warnings.push(`Live research failed (${exec.error}); ${existingEvents.length > 0 ? `preserved ${existingEvents.length} prior persisted event(s).` : 'no persisted evidence available.'}`);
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

        if (researchTelemetry.status === 'completed' || researchTelemetry.status === 'empty') {
          status = 'completed';
          freshResearchSucceeded = true;
          if (researchTelemetry.sourcesBlockedByRobots > 0) {
            limitations.push(`${researchTelemetry.sourcesBlockedByRobots} discovered source(s) blocked by robots.txt policy.`);
          }
          if (researchTelemetry.pagesInaccessible > 0) {
            limitations.push(`${researchTelemetry.pagesInaccessible} source page(s) were inaccessible.`);
          }
          if (researchTelemetry.status === 'empty') {
            limitations.push('Fresh web research executed and returned zero new competitive events.');
          }
        } else if (
          researchTelemetry.status === 'partial' &&
          ((researchTelemetry.sourcesDiscovered ?? 0) > 0 || (researchTelemetry.pagesFetched ?? 0) > 0 || (researchTelemetry.newEventsIndexed ?? 0) > 0)
        ) {
          status = 'partial';
          freshResearchSucceeded = true;
          if (researchTelemetry.sourcesBlockedByRobots > 0) {
            limitations.push(`${researchTelemetry.sourcesBlockedByRobots} discovered source(s) blocked by robots.txt policy.`);
          }
          if (researchTelemetry.pagesInaccessible > 0) {
            limitations.push(`${researchTelemetry.pagesInaccessible} source page(s) were inaccessible.`);
          }
        } else if (
          !forceFreshResearch &&
          (researchTelemetry.status === 'unconfigured' || researchTelemetry.status === 'llm_unconfigured')
        ) {
          status = 'partial';
          freshResearchSucceeded = false;
          warnings.push(
            researchTelemetry.message ||
              (researchTelemetry.status === 'unconfigured'
                ? 'Search provider unconfigured; using persisted PostgreSQL events.'
                : 'GROQ_API_KEY unconfigured for extraction; retrieved source metadata saved.')
          );
          limitations.push(
            researchTelemetry.status === 'unconfigured'
              ? 'No live web search provider configured (TAVILY_API_KEY / BRAVE_SEARCH_API_KEY missing).'
              : 'AI extraction skipped because GROQ_API_KEY is not configured.'
          );
        } else {
          // Force-fresh failures or provider/extraction failures must report failed/timed_out honestly
          status = researchTelemetry.status === 'timeout' ? 'timed_out' : 'failed';
          freshResearchSucceeded = false;
          errorMsg = researchTelemetry.message || `Live research failed with status '${researchTelemetry.status}'.`;
          warnings.push(errorMsg);
          limitations.push(
            forceFreshResearch
              ? `Fresh web research failed (${researchTelemetry.status}); preserved ${existingEvents.length} previously stored event(s) without claiming fresh success.`
              : `Live research failed (${researchTelemetry.status}); falling back to ${existingEvents.length} previously persisted event(s).`
          );
        }
      }
    } else if (existingEvents.length > 0) {
      status = 'reused';
      executionMode = analysisScope === 'evidence_only' ? 'evidence_only_reused' : 'reused_evidence';
      const reusedSourceCount = new Set(existingEvents.map((e) => e.sourceId || e.sourceUrl).filter(Boolean)).size;
      reusedEvidence = deepFreeze({
        reused: true,
        originalCollectedAt,
        reusedEventCount: existingEvents.length,
        reusedSourceCount,
        researchRunId: latestReusableRun?.id || null
      });
      const collectedDesc = originalCollectedAt
        ? ` (collected ${new Date(originalCollectedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC)`
        : '';
      limitations.push(
        analysisScope === 'evidence_only'
          ? `Reused ${existingEvents.length} persisted event(s)${collectedDesc} because analysisScope=evidence_only.`
          : `Reused ${existingEvents.length} recent persisted event(s)${collectedDesc}; fresh web research was not requested.`
      );
    } else {
      status = 'skipped';
      limitations.push(
        analysisScope === 'evidence_only'
          ? 'Fresh web research skipped (analysisScope=evidence_only); zero persisted events exist.'
          : 'Live web research skipped; zero persisted events exist.'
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
      executionMode,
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
      executionMode,
      reusedEvidence,
      freshResearchAttempted,
      freshResearchSucceeded,
      supportingEventIds,
      supportingSourceIds,
      evidenceReferences,
      limitations,
      warnings,
      error: errorMsg,
      output: deepFreeze({
        executedLiveResearch: shouldRunLiveResearch,
        executionMode,
        reusedEvidence,
        freshResearchAttempted,
        freshResearchSucceeded,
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
