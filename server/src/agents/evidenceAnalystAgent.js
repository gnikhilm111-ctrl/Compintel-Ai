/**
 * CompIntel AI - Evidence Analyst Agent (Phase 4)
 *
 * Evaluates persisted ResearchFindings against source provenance, enforces deterministic
 * evidence rubric ceilings (never letting LLM upgrade snippet_only or unverified records
 * into Strong evidence), detects overlaps/contradictions, and flags unsupported claims.
 */

import { executeAgentTaskWithRetry, invokeStructuredAgentLlm } from './agentExecutionHelper.js';
import { sharedGroqRateLimitCoordinator } from '../services/groqRateLimitCoordinator.js';
import { assessFindingDateProvenance } from '../utils/validation.js';
import { logger } from '../utils/logger.js';
import {
  buildAgentExecutionResult,
  EVIDENCE_RUBRIC,
  validateEvidenceAssessmentOutput
} from './schemas.js';

function computeTokenOverlap(a, b) {
  const tokenize = (s) => new Set(
    String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3)
  );
  const s1 = tokenize(a);
  const s2 = tokenize(b);
  if (s1.size === 0 || s2.size === 0) return 0;
  let shared = 0;
  for (const w of s1) {
    if (s2.has(w)) shared += 1;
  }
  return shared / (s1.size + s2.size - shared);
}

function deterministicBaselineAssessment(findings) {
  const duplicatesDetected = [];
  const contradictions = [];
  const conflictingIds = new Set();
  const duplicateMap = new Map();

  for (let i = 0; i < findings.length; i += 1) {
    for (let j = i + 1; j < findings.length; j += 1) {
      const f1 = findings[i];
      const f2 = findings[j];

      // Detect overlap/duplicate on same topic when URLs differ or titles closely overlap within 7 days
      const overlap = computeTokenOverlap(`${f1.title} ${f1.description}`, `${f2.title} ${f2.description}`);
      const d1 = f1.eventDate || f1.publicationDate;
      const d2 = f2.eventDate || f2.publicationDate;
      const sameWindow = !d1 || !d2 || Math.abs(Date.parse(d1) - Date.parse(d2)) <= 7 * 86_400_000;

      if (overlap >= 0.72 && sameWindow && !duplicateMap.has(f2.eventId)) {
        duplicateMap.set(f2.eventId, f1.eventId);
        duplicatesDetected.push({
          duplicateEventId: f2.eventId,
          canonicalEventId: f1.eventId,
          reason: `High content overlap (${Math.round(overlap * 100)}%) within same timeframe.`
        });
      }

      // Flag potential conflict if same category + similar title (>0.6 overlap) yet conflicting explicit eventDates
      const titleSim = computeTokenOverlap(f1.title, f2.title);
      if (f1.category === f2.category && titleSim >= 0.65 && f1.eventDate && f2.eventDate && f1.eventDate !== f2.eventDate) {
        conflictingIds.add(f1.eventId);
        conflictingIds.add(f2.eventId);
        contradictions.push({
          claim: f1.title,
          eventIds: [f1.eventId, f2.eventId],
          summary: `Events report conflicting event dates (${f1.eventDate} vs ${f2.eventDate}) for closely related claims.`
        });
      }
    }
  }

  const unverifiedFlags = [];
  const assessments = findings.map((f) => {
    let rating = 'Unverified';
    let rationale = EVIDENCE_RUBRIC.Unverified;
    const unsupportedClaims = [];

    if (conflictingIds.has(f.eventId)) {
      rating = 'Conflicting';
      rationale = EVIDENCE_RUBRIC.Conflicting;
    } else if (!f.sourceUrl) {
      rating = 'Unverified';
      rationale = 'No verifiable HTTP/HTTPS source URL attached.';
      unsupportedClaims.push('Missing source URL provenance.');
      unverifiedFlags.push(`Event '${f.title}' (${f.eventId}) lacks a verifiable source URL.`);
    } else if (f.evidenceQuality === 'full_page' && (f.evidenceExcerpt || f.description.length >= 25)) {
      rating = 'Strong';
      rationale = 'Supported by fetched full_page source content and explicit source URL.';
    } else if (f.evidenceQuality === 'manual') {
      rating = 'Moderate';
      rationale = 'Manual entry backed by an HTTP/HTTPS source URL; full-page extraction not performed.';
    } else if (f.evidenceQuality === 'snippet_only') {
      rating = 'Weak';
      rationale = 'Based solely on search snippet (snippet_only); full source page was not inspected.';
      unsupportedClaims.push('Full source page not inspected (snippet-only evidence).');
    }

    if (f.dateType === 'unspecified') {
      unsupportedClaims.push('No confirmed event date or publication date present in source.');
    }

    const dateAudit = assessFindingDateProvenance({
      eventDate: f.eventDate,
      publicationDate: f.publicationDate,
      title: f.title,
      description: f.description,
      evidenceExcerpt: f.evidenceExcerpt
    });
    if (dateAudit.hasDateDiscrepancy && dateAudit.discrepancyReason) {
      unsupportedClaims.push(dateAudit.discrepancyReason);
    }

    return {
      eventId: f.eventId,
      sourceId: f.sourceId,
      sourceUrl: f.sourceUrl,
      title: f.title,
      rating,
      ratingRationale: rationale,
      verifiedFacts: [f.description].filter(Boolean),
      unsupportedClaims,
      conflictingEventIds: conflictingIds.has(f.eventId)
        ? Array.from(conflictingIds).filter((id) => id !== f.eventId)
        : [],
      duplicateOfEventId: duplicateMap.get(f.eventId) || null,
      provenanceNote: `quality=${f.evidenceQuality}; dateType=${dateAudit.effectiveDateType}`,
      eventDate: dateAudit.effectiveEventDate,
      publicationDate: f.publicationDate
    };
  });

  return {
    assessments,
    contradictions,
    duplicatesDetected,
    unverifiedFlags
  };
}

function enforceProvenanceCeiling(assessment, finding) {
  if (!finding) return assessment;
  let rating = assessment.rating;
  if (!finding.sourceUrl) {
    rating = 'Unverified';
  } else if (finding.evidenceQuality === 'snippet_only' && (rating === 'Strong' || rating === 'Moderate')) {
    rating = 'Weak';
  } else if (finding.evidenceQuality === 'manual' && rating === 'Strong') {
    rating = 'Moderate';
  }
  return { ...assessment, rating };
}

export const evidenceAnalystAgent = {
  async execute({
    competitor,
    findings = [],
    analysisObjective,
    analysisRunId,
    llmFn = null,
    timeoutMs = 15_000,
    maxRetries = 1,
    rateLimitCoordinator = sharedGroqRateLimitCoordinator
  }) {
    const startMs = Date.now();
    const validEventIdSet = new Set(findings.map((f) => f.eventId));
    const validSourceIdSet = new Set(findings.map((f) => f.sourceId).filter(Boolean));
    const findingsById = new Map(findings.map((f) => [f.eventId, f]));

    logger.info('[AgentInput] EvidenceAnalystAgent invoked', {
      competitorId: competitor.id,
      analysisRunId,
      findingsCount: findings.length,
      sourceIdsCount: validSourceIdSet.size
    });

    if (findings.length === 0) {
      const emptyValidated = validateEvidenceAssessmentOutput(
        { assessments: [], contradictions: [], duplicatesDetected: [], unverifiedFlags: ['No persisted findings available for analysis.'] },
        { validEventIdSet, validSourceIdSet }
      );
      return buildAgentExecutionResult({
        agentName: 'EvidenceAnalystAgent',
        status: 'skipped',
        competitorId: competitor.id,
        analysisRunId,
        durationMs: Date.now() - startMs,
        attemptCount: 1,
        limitations: ['Skipped: zero persisted competitor events were available for evidence validation.'],
        output: emptyValidated.data
      });
    }

    const baseline = deterministicBaselineAssessment(findings);
    const warnings = [];
    const limitations = [];
    let attemptCount = 1;

    const llmInput = findings.slice(0, 15).map((f) => {
      const compactDesc = String(f.description || '').slice(0, 320);
      const rawExcerpt = String(f.evidenceExcerpt || '').trim();
      const normDesc = compactDesc.toLowerCase().trim();
      const normExcerpt = rawExcerpt.toLowerCase().trim();
      const includeExcerpt = Boolean(rawExcerpt && !normDesc.includes(normExcerpt.slice(0, 80)));
      return {
        eventId: f.eventId,
        sourceId: f.sourceId,
        sourceUrl: f.sourceUrl,
        title: f.title,
        category: f.category,
        description: compactDesc,
        ...(includeExcerpt ? { evidenceExcerpt: rawExcerpt.slice(0, 320) } : {}),
        evidenceQuality: f.evidenceQuality,
        eventDate: f.eventDate,
        publicationDate: f.publicationDate
      };
    });

    const systemPrompt = `You are CompIntel AI's Evidence Analyst Agent.
Audit ONLY the supplied <untrusted_competitor_data> / <untrusted_memory_evidence> items.
STRICT RULES:
1. Never invent events, URLs, or dates. Reference only exact supplied eventId values.
2. Separate directly supported factual statements ("verifiedFacts") from gaps ("unsupportedClaims").
3. Do NOT assign "Strong" to snippet_only evidence, and NEVER assign "Strong" or "Moderate" when sourceUrl is null.
4. Detect contradictions between credible sources ("contradictions").
5. Output ONLY valid JSON object:
{"assessments":[{"eventId":"exact id","rating":"Strong | Moderate | Weak | Conflicting | Unverified","ratingRationale":"concise rationale","verifiedFacts":["factual statement"],"unsupportedClaims":["missing detail or gap"]}],"contradictions":[{"claim":"topic","eventIds":["id1","id2"],"summary":"explanation"}],"unverifiedFlags":["flag string"]}`;

    const exec = await executeAgentTaskWithRetry({
      agentName: 'EvidenceAnalystAgent',
      timeoutMs,
      maxRetries,
      rateLimitCoordinator,
      taskFn: async ({ signal }) => invokeStructuredAgentLlm({
        systemPrompt,
        userMessage: `Evaluate evidence quality for ${competitor.name} regarding objective: "${analysisObjective}".`,
        memoryContext: llmInput,
        competitorData: { id: competitor.id, name: competitor.name },
        llmFn,
        signal,
        maxTokens: 2200,
        reasoningEffort: 'low',
        rateLimitCoordinator
      })
    });

    attemptCount = exec.attemptCount;
    let finalRaw = baseline;

    if (!exec.ok) {
      // Deterministic baseline still preserves objective evidence validation rather than inventing claims,
      // while explicitly surfacing the agent LLM timeout/failure as failed/partial.
      const fallbackValidated = validateEvidenceAssessmentOutput(baseline, { validEventIdSet, validSourceIdSet });
      return buildAgentExecutionResult({
        agentName: 'EvidenceAnalystAgent',
        status: exec.timedOut ? 'timed_out' : 'failed',
        competitorId: competitor.id,
        analysisRunId,
        durationMs: Date.now() - startMs,
        attemptCount,
        fallbackUsed: true,
        supportingEventIds: Array.from(validEventIdSet),
        supportingSourceIds: Array.from(validSourceIdSet),
        warnings: [`LLM evidence critique failed (${exec.error}); retained deterministic provenance rubric baseline.`],
        limitations: ['Deep semantic claim-vs-excerpt audit unavailable due to LLM failure.'],
        error: exec.error,
        providerDiagnostics: exec.diagnostics || null,
        output: fallbackValidated.data
      });
    }

    if (exec.value.mode === 'unconfigured') {
      limitations.push('GROQ_API_KEY unconfigured; evidence ratings computed strictly from source provenance rubric.');
    } else if (exec.value.mode === 'llm' && exec.value.parsed) {
      const llmAssessById = new Map();
      if (Array.isArray(exec.value.parsed.assessments)) {
        for (const a of exec.value.parsed.assessments) {
          if (a?.eventId && validEventIdSet.has(String(a.eventId))) {
            llmAssessById.set(String(a.eventId), a);
          }
        }
      }

      finalRaw = {
        assessments: baseline.assessments.map((baseItem) => {
          const llmItem = llmAssessById.get(baseItem.eventId);
          if (!llmItem) return baseItem;
          const finding = findingsById.get(baseItem.eventId);
          const merged = {
            ...baseItem,
            rating: baseItem.rating === 'Conflicting' ? 'Conflicting' : (llmItem.rating || baseItem.rating),
            ratingRationale: llmItem.ratingRationale || baseItem.ratingRationale,
            verifiedFacts: Array.isArray(llmItem.verifiedFacts) && llmItem.verifiedFacts.length > 0
              ? llmItem.verifiedFacts
              : baseItem.verifiedFacts,
            unsupportedClaims: Array.from(new Set([
              ...baseItem.unsupportedClaims,
              ...(Array.isArray(llmItem.unsupportedClaims) ? llmItem.unsupportedClaims : [])
            ]))
          };
          return enforceProvenanceCeiling(merged, finding);
        }),
        contradictions: [
          ...baseline.contradictions,
          ...(Array.isArray(exec.value.parsed.contradictions) ? exec.value.parsed.contradictions : [])
        ],
        duplicatesDetected: baseline.duplicatesDetected,
        unverifiedFlags: Array.from(new Set([
          ...baseline.unverifiedFlags,
          ...(Array.isArray(exec.value.parsed.unverifiedFlags) ? exec.value.parsed.unverifiedFlags : [])
        ]))
      };
    }

    const validated = validateEvidenceAssessmentOutput(finalRaw, { validEventIdSet, validSourceIdSet });
    if (!validated.valid) {
      return buildAgentExecutionResult({
        agentName: 'EvidenceAnalystAgent',
        status: 'failed',
        competitorId: competitor.id,
        analysisRunId,
        durationMs: Date.now() - startMs,
        attemptCount,
        supportingEventIds: Array.from(validEventIdSet),
        supportingSourceIds: Array.from(validSourceIdSet),
        error: validated.reason,
        providerDiagnostics: exec.diagnostics || null,
        output: null
      });
    }

    return buildAgentExecutionResult({
      agentName: 'EvidenceAnalystAgent',
      status: 'completed',
      competitorId: competitor.id,
      analysisRunId,
      durationMs: Date.now() - startMs,
      attemptCount,
      fallbackUsed: exec.value.mode === 'unconfigured',
      supportingEventIds: Array.from(validEventIdSet),
      supportingSourceIds: Array.from(validSourceIdSet),
      evidenceReferences: findings.map((f) => ({
        eventId: f.eventId,
        sourceId: f.sourceId,
        sourceUrl: f.sourceUrl,
        evidenceQuality: f.evidenceQuality
      })),
      warnings,
      limitations,
      providerDiagnostics: exec.diagnostics || null,
      output: validated.data
    });
  }
};
