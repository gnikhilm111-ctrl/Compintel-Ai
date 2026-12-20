import React, { useEffect, useState } from 'react';
import {
  BrainCircuit, ShieldCheck, AlertTriangle, TrendingUp, Target,
  Compass, ExternalLink, Clock, AlertCircle, CheckCircle2, Info
} from 'lucide-react';

function getRatingBadgeClass(rating) {
  switch (rating) {
    case 'Strong':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    case 'Moderate':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
    case 'Weak':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    case 'Conflicting':
      return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
    default:
      return 'bg-slate-700/50 text-slate-300 border-slate-600/60';
  }
}

function getAgentStatusClass(status) {
  if (status === 'completed') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  if (status === 'reused') return 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30';
  if (status === 'partial') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  if (status === 'skipped') return 'bg-slate-800 text-slate-400 border-slate-700';
  return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
}

export default function IntelligenceReportPanel({
  competitor,
  running,
  onRunAnalysis,
  activeReport,
  agentStatuses,
  previousRuns = [],
  onSelectPreviousRun,
  loadingPreviousRun
}) {
  const [objective, setObjective] = useState(
    `Evaluate ${competitor?.name || 'competitor'} product, pricing, partnership moves, and strategic positioning`
  );
  const [scope, setScope] = useState('full');
  const [forceFreshResearch, setForceFreshResearch] = useState(false);

  useEffect(() => {
    setObjective(
      `Evaluate ${competitor?.name || 'competitor'} product, pricing, partnership moves, and strategic positioning`
    );
  }, [competitor?.id, competitor?.name]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!objective.trim() || running) return;
    onRunAnalysis({
      analysisObjective: objective.trim(),
      analysisScope: scope,
      forceFreshResearch
    });
  };

  const report = activeReport;
  const effectiveStatuses = report?.agentStatuses || agentStatuses || null;

  return (
    <div className="glass-panel rounded-2xl p-6 border border-brand-500/30 bg-slate-950/90 space-y-6">
      {/* Header & Trigger Form */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="flex items-center space-x-3">
          <div className="p-2.5 rounded-xl bg-brand-600/20 text-brand-400 border border-brand-500/30">
            <BrainCircuit className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-white">
              Multi-Agent Intelligence Analysis Team
            </h3>
            <p className="text-xs text-slate-400">
              Coordinated Research, Evidence Audit, Market Intelligence, and Strategy Synthesis grounded in PostgreSQL & Hindsight
            </p>
          </div>
        </div>

        {Array.isArray(previousRuns) && previousRuns.length > 0 && (
          <div className="flex items-center gap-2 text-xs">
            <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <select
              aria-label="Load previous intelligence report"
              defaultValue=""
              disabled={loadingPreviousRun}
              onChange={(e) => {
                if (e.target.value && onSelectPreviousRun) {
                  onSelectPreviousRun(e.target.value);
                }
              }}
              className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
            >
              <option value="" disabled>
                {loadingPreviousRun ? 'Loading report...' : `Previous Reports (${previousRuns.length})`}
              </option>
              {previousRuns.map((run) => (
                <option key={run.id} value={run.id}>
                  [{run.status}] {new Date(run.startedAt).toLocaleString()} — {(run.objective || '').slice(0, 45)}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-3">
          <input
            type="text"
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder="Analysis objective (e.g. Assess Q3 enterprise pricing shifts)"
            className="lg:col-span-2 bg-slate-900 border border-slate-700 rounded-xl px-3.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-brand-500"
          />

          <select
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
          >
            <option value="full">Scope: Full Multi-Agent Team</option>
            <option value="evidence_only">Scope: Research & Evidence Audit Only</option>
            <option value="market_and_strategy">Scope: Market & Strategy Focus</option>
            <option value="quick">Scope: Quick Persisted Review</option>
          </select>

          <button
            type="submit"
            disabled={running || !objective.trim()}
            className="flex items-center justify-center space-x-2 px-4 py-2 rounded-xl bg-gradient-to-r from-brand-600 to-indigo-600 hover:from-brand-500 hover:to-indigo-500 text-white text-xs font-semibold disabled:opacity-50"
          >
            <BrainCircuit className={`w-4 h-4 ${running ? 'animate-spin' : ''}`} />
            <span>{running ? 'Running Multi-Agent Analysis...' : 'Run Intelligence Analysis'}</span>
          </button>
        </div>

        <label className="inline-flex items-center space-x-2 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={forceFreshResearch}
            onChange={(e) => setForceFreshResearch(e.target.checked)}
            className="rounded border-slate-700 bg-slate-900 text-brand-500 focus:ring-brand-500"
          />
          <span>Force fresh public web research via configured search provider before analyzing</span>
        </label>
      </form>

      {/* Honest Agent Execution Status Strip (reflects real backend completion only) */}
      {effectiveStatuses && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-300">
              Agent Execution Telemetry
            </span>
            {report?.status && (
              <span className={`px-2.5 py-0.5 rounded-full border font-mono text-[11px] uppercase ${getAgentStatusClass(report.status)}`}>
                Run Status: {report.status}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {Object.entries(effectiveStatuses).map(([agentName, info]) => {
              const retryCount = info.retryCount ?? Math.max(0, (info.attemptCount ?? 1) - 1);
              const isRetried = Boolean(info.retried || retryCount > 0 || info.providerDiagnostics?.recoveredAfterRetry);
              const isFallback = Boolean(info.fallbackUsed);
              const waitMs = info.waitDurationMs ?? info.providerDiagnostics?.waitDurationMs ?? info.providerDiagnostics?.actualRetryDelayMs ?? 0;
              const httpStatus = info.httpStatus ?? info.providerDiagnostics?.httpStatus ?? null;
              const errorCategory = info.errorCategory ?? info.providerDiagnostics?.errorCategory ?? null;
              const lastErrStatus = info.providerDiagnostics?.lastErrorHttpStatus ?? null;
              const requestedDelayMs = info.providerDiagnostics?.requestedRetryDelayMs ?? info.providerDiagnostics?.retryAfterMs ?? null;

              return (
                <div key={agentName} className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-semibold text-slate-200 truncate">{agentName}</span>
                    <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-mono uppercase ${getAgentStatusClass(info.status)}`}>
                        {info.status}
                      </span>
                      {isRetried && (
                        <span className="px-1.5 py-0.5 rounded border text-[10px] font-mono uppercase bg-sky-500/15 text-sky-300 border-sky-500/30">
                          retried{retryCount > 0 ? ` ×${retryCount}` : ''}
                        </span>
                      )}
                      {isFallback && (
                        <span className="px-1.5 py-0.5 rounded border text-[10px] font-mono uppercase bg-amber-500/15 text-amber-300 border-amber-500/30">
                          fallback
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {info.durationMs ?? 0}ms • attempts: {info.attemptCount ?? 1}
                    {waitMs > 0 ? ` • waited: ${waitMs}ms` : ''}
                  </div>
                  {info.status === 'reused' && info.reusedEvidence && (
                    <div className="text-[11px] text-cyan-300/90 space-y-0.5">
                      <div>Reused {info.reusedEvidence.reusedEventCount} persisted event(s)</div>
                      {info.reusedEvidence.originalCollectedAt && (
                        <div className="text-slate-400">
                          Collected: {new Date(info.reusedEvidence.originalCollectedAt).toLocaleString()}
                        </div>
                      )}
                    </div>
                  )}
                  {info.freshResearchAttempted && info.researchTelemetry && (
                    <div className="text-[11px] text-slate-300">
                      Fresh ({info.researchTelemetry.provider || 'search'}): {info.researchTelemetry.sourcesDiscovered ?? 0} found • {info.researchTelemetry.pagesFetched ?? 0} fetched • {info.researchTelemetry.newEventsIndexed ?? 0} indexed
                    </div>
                  )}
                  {info.status === 'completed' && isRetried && lastErrStatus && (
                    <div className="text-[11px] text-sky-300/90">
                      Recovered after HTTP {lastErrStatus}{info.providerDiagnostics?.lastErrorCategory ? ` (${info.providerDiagnostics.lastErrorCategory})` : ''}
                    </div>
                  )}
                  {(info.status === 'failed' || info.status === 'timed_out') && (httpStatus || errorCategory || requestedDelayMs) && (
                    <div className="text-[11px] text-amber-300/90 font-mono">
                      {[
                        httpStatus ? `HTTP ${httpStatus}` : null,
                        errorCategory || null,
                        requestedDelayMs ? `retryAfter=${requestedDelayMs}ms` : null
                      ].filter(Boolean).join(' • ')}
                    </div>
                  )}
                  {info.error && (
                    <div className="text-[11px] text-rose-400 line-clamp-2">{info.error}</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Structured Report View */}
      {report && (
        <div className="space-y-6 pt-2 border-t border-slate-800">
          {report.status === 'partial' && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/40 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center space-x-2 text-amber-300 font-semibold">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Partial Intelligence Report — Not all pipeline stages completed with LLM synthesis.</span>
              </div>
              {report.researchSummary?.reusedEvidence?.reused && (
                <span className="text-[11px] font-mono text-cyan-300">
                  Evidence Reused: {report.researchSummary.reusedEvidence.reusedEventCount} event(s)
                </span>
              )}
            </div>
          )}

          {/* Warnings & Incomplete Analysis Indicators */}
          {(report.warnings?.length > 0 || report.unknownsAndLimitations?.length > 0) && (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2 text-xs">
              <div className="flex items-center space-x-2 text-amber-300 font-semibold">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Warnings, Assumptions & Evidence Limitations</span>
              </div>
              <ul className="list-disc list-inside space-y-1 text-slate-300">
                {[...(report.warnings || []), ...(report.unknownsAndLimitations || [])].map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {/* 1. Verified Observations */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <h4 className="text-sm font-bold text-white">1. Verified Observations & Source Evidence</h4>
              </div>
              {report.evidenceSummary && (
                <span className="text-[11px] text-slate-400 font-mono">
                  Strong: {report.evidenceSummary.countsByRating?.Strong ?? 0} • Weak: {report.evidenceSummary.countsByRating?.Weak ?? 0} • Unverified: {report.evidenceSummary.countsByRating?.Unverified ?? 0}
                </span>
              )}
            </div>

            {report.verifiedObservations?.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
                No persisted factual observations available for this competitor yet.
              </div>
            ) : (
              <div className="space-y-2">
                {report.verifiedObservations.map((obs) => {
                  const dateBadgeText = obs.dateType === 'publication_date_discrepancy'
                    ? `Published: ${obs.publicationDate || obs.eventDate || 'Unknown'} (text cites ${obs.referencedHistoricalYears?.join(', ') || 'historical year'})`
                    : obs.eventDate
                      ? `Event: ${obs.eventDate}`
                      : obs.publicationDate
                        ? `Published: ${obs.publicationDate}`
                        : 'Date: Unspecified';
                  const dateBadgeClass = obs.dateType === 'publication_date_discrepancy'
                    ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                    : 'bg-slate-800 text-slate-300';

                  return (
                    <div key={obs.eventId} className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-white">{obs.title}</span>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${getRatingBadgeClass(obs.evidenceRating)}`}>
                            {obs.evidenceRating}
                          </span>
                          {obs.evidenceQuality && (
                            <span className="px-2 py-0.5 rounded bg-slate-800/90 text-slate-400 font-mono text-[10px]">
                              {obs.evidenceQuality}
                            </span>
                          )}
                          <span className={`px-2 py-0.5 rounded font-mono text-[10px] ${dateBadgeClass}`}>
                            {dateBadgeText}
                          </span>
                        </div>
                      </div>
                      <p className="text-slate-300">{obs.description}</p>
                      {obs.ratingRationale && (
                        <p className="text-[11px] text-slate-400 italic">{obs.ratingRationale}</p>
                      )}
                      {Array.isArray(obs.unsupportedClaims) && obs.unsupportedClaims.length > 0 && (
                        <div className="text-[11px] text-amber-300/90 bg-amber-500/5 border border-amber-500/20 rounded-lg px-2.5 py-1.5 space-y-0.5">
                          {obs.unsupportedClaims.map((claim, ci) => (
                            <div key={ci}>• {claim}</div>
                          ))}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                        <span className="font-mono">eventId: {obs.eventId}</span>
                        {obs.sourceUrl && (
                          <a
                            href={obs.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-brand-400 hover:text-brand-300 underline"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Source</span>
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. Evidence-Based Interpretations & Trends */}
          <div className="space-y-3">
            <div className="flex items-center space-x-2">
              <TrendingUp className="w-4 h-4 text-indigo-400" />
              <h4 className="text-sm font-bold text-white">2. Observed Trends & Evidence-Based Interpretations</h4>
            </div>
            {report.evidenceBasedInterpretations?.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
                No trend interpretations generated for this run.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {report.evidenceBasedInterpretations.map((item, idx) => (
                  <div key={idx} className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-white">{item.title}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
                        {item.observationStatus === 'speculative_interpretation' ? 'Interpretation' : 'Observed Trend'}
                      </span>
                    </div>
                    <p className="text-slate-300">{item.interpretation}</p>
                    {item.supportingEventIds?.length > 0 && (
                      <div className="text-[10px] font-mono text-slate-400">
                        Refs: {item.supportingEventIds.join(', ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3. Opportunities & Competitive Threats */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center space-x-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <h4 className="text-sm font-bold text-white">3. Opportunities</h4>
              </div>
              {report.opportunities?.length === 0 ? (
                <p className="text-xs text-slate-400 p-3 rounded-xl bg-slate-900/60 border border-slate-800">
                  No opportunities identified from available evidence.
                </p>
              ) : (
                report.opportunities.map((opp) => (
                  <div key={opp.id} className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-1">
                    <div className="font-semibold text-emerald-300">{opp.title}</div>
                    <p className="text-slate-300">{opp.rationale}</p>
                    <div className="text-[10px] font-mono text-slate-400">Refs: {opp.supportingEventIds?.join(', ')}</div>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 text-rose-400" />
                <h4 className="text-sm font-bold text-white">4. Competitive Threats</h4>
              </div>
              {report.threats?.length === 0 ? (
                <p className="text-xs text-slate-400 p-3 rounded-xl bg-slate-900/60 border border-slate-800">
                  No specific threats identified from available evidence.
                </p>
              ) : (
                report.threats.map((threat) => (
                  <div key={threat.id} className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-rose-300">{threat.title}</span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                        {threat.severity}
                      </span>
                    </div>
                    <p className="text-slate-300">{threat.rationale}</p>
                    <div className="text-[10px] font-mono text-slate-400">Refs: {threat.supportingEventIds?.join(', ')}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* 5. Strategic Recommendations */}
          <div className="space-y-3">
            <div className="flex items-center space-x-2">
              <Target className="w-4 h-4 text-brand-400" />
              <h4 className="text-sm font-bold text-white">5. Actionable Strategic Recommendations</h4>
            </div>
            {report.strategicRecommendations?.length === 0 ? (
              report.strategyFallbackSummary ? (
                <div className="p-4 rounded-xl bg-amber-500/5 border border-amber-500/35 text-xs space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center space-x-2 text-amber-300 font-semibold">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{report.strategyFallbackSummary.label || 'Fallback Evidence Summary (Not LLM-Generated Strategy)'}</span>
                    </div>
                    <span className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 text-amber-300 font-mono text-[10px]">
                      FALLBACK • NON-LLM
                    </span>
                  </div>
                  <p className="text-slate-300">{report.strategyFallbackSummary.reason}</p>
                  {report.strategyFallbackSummary.evidenceCoverage && (
                    <div className="text-[11px] font-mono text-slate-400">
                      Preserved Evidence: {report.strategyFallbackSummary.evidenceCoverage.totalEvents} event(s) (Strong: {report.strategyFallbackSummary.evidenceCoverage.strongCount}, Moderate: {report.strategyFallbackSummary.evidenceCoverage.moderateCount}, Weak: {report.strategyFallbackSummary.evidenceCoverage.weakCount}, Unverified: {report.strategyFallbackSummary.evidenceCoverage.unverifiedCount})
                    </div>
                  )}
                  {report.strategyFallbackSummary.preservedFindings?.length > 0 && (
                    <ul className="space-y-1 text-slate-300 list-disc list-inside">
                      {report.strategyFallbackSummary.preservedFindings.map((pf) => (
                        <li key={pf.eventId}>
                          <span className="font-semibold text-white">{pf.title}</span>{' '}
                          <span className="font-mono text-[10px] text-slate-400">[{pf.rating || pf.evidenceQuality} • {pf.eventId}]</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {report.strategyFallbackSummary.limitations?.length > 0 && (
                    <div className="text-[11px] text-amber-200/80 border-t border-amber-500/20 pt-2 space-y-0.5">
                      {report.strategyFallbackSummary.limitations.map((lim, i) => (
                        <div key={i}>• {lim}</div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400 flex items-center space-x-2">
                  <Compass className="w-4 h-4 text-slate-500 shrink-0" />
                  <span>No LLM-synthesized recommendations available (ensure GROQ_API_KEY and persisted evidence are present).</span>
                </div>
              )
            ) : (
              <div className="space-y-2.5">
                {report.strategicRecommendations.map((rec) => (
                  <div key={rec.id} className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-white">{rec.title}</span>
                      <span className="px-2 py-0.5 rounded bg-brand-500/20 text-brand-300 border border-brand-500/30 font-mono text-[10px]">
                        Priority: {rec.priority}
                      </span>
                    </div>
                    <p className="text-slate-200 font-medium">{rec.action}</p>
                    <p className="text-slate-400">{rec.rationale}</p>
                    <div className="text-[10px] font-mono text-slate-400">
                      Supporting Evidence: {rec.supportingEventIds?.join(', ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 6. Hindsight Context Status Footer */}
          {report.hindsightContext && (
            <div className="flex items-center space-x-2 text-[11px] text-slate-400 pt-2 border-t border-slate-800/80">
              <Info className="w-3.5 h-3.5 text-slate-500" />
              <span>
                Hindsight Memory Status: {report.hindsightContext.status} ({report.hindsightContext.retrievedCount} competitor-isolated memory node(s)) • Report generated {new Date(report.generatedAt).toLocaleString()}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
