import React, { useState } from 'react';
import {
  Bell, ShieldAlert, Compass, GitCompare, Radar, Target,
  TrendingUp, Check, XCircle, CheckCircle2, Info, AlertTriangle
} from 'lucide-react';

const TABS = [
  { id: 'overview', label: 'Priority & Alerts', icon: Bell },
  { id: 'movements', label: 'Movements', icon: TrendingUp },
  { id: 'threats_opps', label: 'Threats & Opportunities', icon: ShieldAlert },
  { id: 'signals', label: 'Predictive Signals', icon: Radar },
  { id: 'recommendations', label: 'Recommendations', icon: Target },
  { id: 'gap', label: 'Gap Analysis', icon: GitCompare }
];

function formatScoreBadge(score) {
  if (typeof score !== 'number') return 'bg-slate-800 text-slate-300 border-slate-700';
  if (score >= 80) return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  if (score >= 55) return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
}

function getAlertBadge(status) {
  if (status === 'new') return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  if (status === 'acknowledged') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  if (status === 'resolved') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  return 'bg-slate-800 text-slate-400 border-slate-700';
}

export default function StrategicIntelligenceTabs({
  competitor,
  competitorsList = [],
  overview = null,
  activeReport = null,
  loadingOverview = false,
  onUpdateAlertStatus,
  updatingAlertId = null,
  onRunGapAnalysis,
  runningGap = false
}) {
  const [activeTab, setActiveTab] = useState('overview');
  const [selectedPeers, setSelectedPeers] = useState([]);

  const movements = activeReport?.movements?.length ? activeReport.movements : (overview?.movements || []);
  const threats = activeReport?.threats?.length ? activeReport.threats : (overview?.threats || []);
  const opportunities = activeReport?.opportunities?.length ? activeReport.opportunities : (overview?.opportunities || []);
  const signals = activeReport?.predictiveSignals?.length ? activeReport.predictiveSignals : (overview?.predictiveSignals || []);
  const recommendations = activeReport?.strategicRecommendations?.length
    ? activeReport.strategicRecommendations
    : (overview?.recommendations || []);
  const alerts = overview?.alerts || [];
  const gapAnalysis = activeReport?.gapAnalysis || (overview?.gapAnalyses?.[0] || null);

  const prioritizedFeed = activeReport?.prioritizedFeed?.length
    ? activeReport.prioritizedFeed
    : [
        ...threats.map((t) => ({ kind: 'threat', title: t.title, category: t.category, priorityScore: t.priorityScore, explainability: t.priorityBreakdown?.explainability, supportingEventIds: t.supportingEventIds })),
        ...movements.map((m) => ({ kind: 'movement', title: m.newState || m.description, category: m.category, priorityScore: m.priorityScore, explainability: m.priorityBreakdown?.explainability, supportingEventIds: m.supportingEventIds })),
        ...opportunities.map((o) => ({ kind: 'opportunity', title: o.title, category: o.category, priorityScore: o.priorityScore, explainability: o.priorityBreakdown?.explainability, supportingEventIds: o.supportingEventIds })),
        ...recommendations.map((r) => ({ kind: 'recommendation', title: r.title, category: r.category, priorityScore: r.priorityScore, explainability: r.priorityBreakdown?.explainability, supportingEventIds: r.supportingEventIds }))
      ].sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));

  const peerOptions = competitorsList.filter((c) => c.id !== competitor?.id);

  const togglePeer = (peerId) => {
    setSelectedPeers((prev) => (prev.includes(peerId) ? prev.filter((id) => id !== peerId) : [...prev, peerId]));
  };

  return (
    <div className="glass-panel rounded-2xl p-6 border border-slate-800 space-y-5 bg-slate-950/90">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div className="flex items-center space-x-2.5">
          <Compass className="w-5 h-5 text-brand-400" />
          <div>
            <h3 className="text-base font-bold text-white">
              Strategic Intelligence & Decision Support ({competitor?.name})
            </h3>
            <p className="text-xs text-slate-400">
              Evidence-prioritized movements, threats, opportunities, predictive signals, comparative gaps, and early-warning alerts
            </p>
          </div>
        </div>
        {loadingOverview && (
          <span className="text-xs text-slate-400">Refreshing strategic intelligence...</span>
        )}
      </div>

      {/* Tab Bar */}
      <div className="flex flex-wrap gap-1.5 bg-slate-900/80 p-1.5 rounded-xl border border-slate-800">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                active
                  ? 'bg-brand-600 text-white shadow'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
              {t.id === 'overview' && alerts.filter((a) => a.status === 'new').length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[10px]">
                  {alerts.filter((a) => a.status === 'new').length}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 1. Prioritized Feed & Early-Warning Alerts */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Prioritized Feed */}
          <div className="space-y-3">
            <h4 className="text-sm font-bold text-white">Prioritized Intelligence Feed</h4>
            {prioritizedFeed.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
                No prioritized intelligence records yet. Run Multi-Agent Intelligence Analysis above to compute transparent scores.
              </div>
            ) : (
              <div className="space-y-2">
                {prioritizedFeed.slice(0, 8).map((item, idx) => (
                  <div key={idx} className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-white">
                        <span className="uppercase text-[10px] font-mono text-brand-400 mr-2">[{item.kind}]</span>
                        {item.title}
                      </span>
                      <span className={`px-2 py-0.5 rounded border font-mono text-[10px] shrink-0 ${formatScoreBadge(item.priorityScore)}`}>
                        Score: {item.priorityScore ?? 'N/A'}/100
                      </span>
                    </div>
                    {item.explainability && (
                      <div className="text-[11px] text-slate-400">
                        Basis: {item.explainability.evidenceBasis} • Recency: {item.explainability.recencyBasis}
                        {item.explainability.capApplied ? ` • ${item.explainability.capApplied}` : ''}
                      </div>
                    )}
                    {item.supportingEventIds?.length > 0 && (
                      <div className="text-[10px] font-mono text-slate-500">
                        Refs: {item.supportingEventIds.join(', ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Alerts Management */}
          <div className="space-y-3">
            <h4 className="text-sm font-bold text-white">Continuous Early-Warning Alerts</h4>
            {alerts.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
                No early-warning alerts triggered for {competitor?.name}. Alerts generate automatically when verified high-signal events arrive.
              </div>
            ) : (
              <div className="space-y-2">
                {alerts.map((alert) => (
                  <div key={alert.id} className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-semibold text-white block">{alert.title}</span>
                        <span className="text-[11px] text-slate-400">{alert.severity} • {alert.category}</span>
                      </div>
                      <span className={`px-2 py-0.5 rounded border font-mono text-[10px] uppercase ${getAlertBadge(alert.status)}`}>
                        {alert.status}
                      </span>
                    </div>
                    <p className="text-slate-300">{alert.description}</p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {alert.status !== 'acknowledged' && alert.status !== 'resolved' && (
                        <button
                          type="button"
                          disabled={updatingAlertId === alert.id}
                          onClick={() => onUpdateAlertStatus?.(alert.id, 'acknowledged')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-[11px] font-semibold"
                        >
                          <Check className="w-3 h-3" /> Acknowledge
                        </button>
                      )}
                      {alert.status !== 'resolved' && (
                        <button
                          type="button"
                          disabled={updatingAlertId === alert.id}
                          onClick={() => onUpdateAlertStatus?.(alert.id, 'resolved')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-[11px] font-semibold"
                        >
                          <CheckCircle2 className="w-3 h-3" /> Resolve
                        </button>
                      )}
                      {alert.status !== 'dismissed' && (
                        <button
                          type="button"
                          disabled={updatingAlertId === alert.id}
                          onClick={() => onUpdateAlertStatus?.(alert.id, 'dismissed')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[11px] font-semibold"
                        >
                          <XCircle className="w-3 h-3" /> Dismiss
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2. Competitor Movement Timeline */}
      {activeTab === 'movements' && (
        <div className="space-y-3">
          <h4 className="text-sm font-bold text-white">Competitor Movement Timeline</h4>
          {movements.length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
              No competitor movements recorded yet. Run Multi-Agent Intelligence Analysis to detect state transitions.
            </div>
          ) : (
            <div className="space-y-2.5">
              {movements.map((mv, idx) => (
                <div key={mv.id || idx} className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="px-2.5 py-0.5 rounded bg-brand-500/15 text-brand-300 border border-brand-500/30 font-semibold">
                      {mv.category}
                    </span>
                    <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono">
                      {mv.isNewlyDiscoveredOnly && (
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 border border-amber-500/30">
                          Newly Discovered Historical Signal
                        </span>
                      )}
                      <span>Significance: {mv.strategicSignificance || 'Medium'}</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-lg bg-slate-950/80 border border-slate-800/80">
                    <div>
                      <span className="text-[10px] uppercase text-slate-500 block">Previous Known State</span>
                      <span className="text-slate-300">{mv.previousState || 'Insufficient historical baseline'}</span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-500 block">Newly Observed State</span>
                      <span className="text-white font-semibold">{mv.newState}</span>
                    </div>
                  </div>
                  <p className="text-slate-300">{mv.whyItMatters}</p>
                  <div className="text-[10px] font-mono text-slate-500">
                    Events: {mv.supportingEventIds?.join(', ') || 'None'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3. Threat & Opportunity Discovery */}
      {activeTab === 'threats_opps' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="space-y-3">
            <h4 className="text-sm font-bold text-white">Threat Detection Engine</h4>
            {threats.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
                No threats detected from persisted evidence yet.
              </div>
            ) : (
              threats.map((th, idx) => (
                <div key={th.id || idx} className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-rose-300">{th.title}</span>
                    <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 font-mono text-[10px]">
                      {th.severity} • {th.signalClassification || 'observed_threat'}
                    </span>
                  </div>
                  <p className="text-slate-300">{th.explanation || th.rationale || th.description}</p>
                  <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
                    <span>Likelihood: {th.likelihood || 'Medium'}</span>
                    <span>• Impact: {th.potentialImpact || 'Medium'}</span>
                    <span>• Urgency: {th.urgency || 'Medium'}</span>
                  </div>
                  {th.responseOptions?.length > 0 && (
                    <div className="text-[11px] text-slate-300">
                      <span className="text-slate-400 font-semibold">Response options: </span>
                      {th.responseOptions.join('; ')}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="space-y-3">
            <h4 className="text-sm font-bold text-white">Opportunity Discovery Engine</h4>
            {opportunities.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
                No opportunities identified yet.
              </div>
            ) : (
              opportunities.map((opp, idx) => (
                <div key={opp.id || idx} className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-emerald-300">{opp.title}</span>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-[10px]">
                      {opp.classification === 'observed_gap' ? 'Observed Gap' : 'Hypothesis'}
                    </span>
                  </div>
                  <p className="text-slate-300">{opp.description || opp.rationale}</p>
                  <div className="text-[11px] text-slate-400">
                    Feasibility: {opp.feasibility || 'Medium'} {opp.targetSegment ? `• Segment: ${opp.targetSegment}` : ''}
                  </div>
                  {opp.nextSteps?.length > 0 && (
                    <div className="text-[11px] text-slate-300">
                      <span className="text-slate-400 font-semibold">Validation steps: </span>
                      {opp.nextSteps.join('; ')}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 4. Predictive Market Signals */}
      {activeTab === 'signals' && (
        <div className="space-y-3">
          <h4 className="text-sm font-bold text-white">Cautious Predictive Market Signals</h4>
          {signals.length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>Insufficient historical events to emit predictive signals.</span>
            </div>
          ) : (
            <div className="space-y-2.5">
              {signals.map((sig, idx) => (
                <div key={sig.id || idx} className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-white">{sig.title}</span>
                    <span className="px-2.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-mono text-[10px]">
                      {sig.signalStrength} (Confidence: {sig.confidenceLevel})
                    </span>
                  </div>
                  <p className="text-slate-300">{sig.futureImplication}</p>
                  <div className="text-[11px] text-slate-400">
                    <span className="font-semibold text-slate-300">Observed Pattern: </span>
                    {sig.observedPattern}
                  </div>
                  {sig.alternativeExplanations?.length > 0 && (
                    <div className="text-[11px] text-slate-400">
                      <span className="font-semibold text-slate-300">Alternative explanations: </span>
                      {sig.alternativeExplanations.join('; ')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 5. Actionable Recommendations */}
      {activeTab === 'recommendations' && (
        <div className="space-y-3">
          <h4 className="text-sm font-bold text-white">Evidence-Linked Strategic Recommendations</h4>
          {recommendations.length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400">
              No actionable strategic recommendations persisted yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {recommendations.map((rec, idx) => (
                <div key={rec.id || idx} className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-white">{rec.title}</span>
                    <div className="flex items-center gap-2 font-mono text-[10px]">
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300">{rec.category}</span>
                      <span className="px-2 py-0.5 rounded bg-brand-500/20 text-brand-300 border border-brand-500/30">
                        {rec.priority} • Complexity: {rec.complexity || 'Medium'}
                      </span>
                    </div>
                  </div>
                  <p className="text-slate-200">{rec.description || rec.action}</p>
                  <div className="text-[11px] text-slate-400">
                    <span className="font-semibold text-slate-300">Objective: </span>{rec.businessObjective}
                  </div>
                  {rec.nextSteps?.length > 0 && (
                    <div className="text-[11px] text-slate-300">
                      <span className="font-semibold text-slate-400">Next steps: </span>{rec.nextSteps.join(' -> ')}
                    </div>
                  )}
                  <div className="text-[10px] font-mono text-slate-500">
                    Evidence Refs: {rec.supportingEventIds?.join(', ') || 'None'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 6. Comparative Gap Analysis */}
      {activeTab === 'gap' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-bold text-white">Comparative Strategic Gap Analysis</h4>
              <p className="text-[11px] text-slate-400">
                Missing dimensions are marked &quot;Unknown / Not Assessed&quot; and never interpreted as weaknesses.
              </p>
            </div>
            <button
              type="button"
              disabled={runningGap || peerOptions.length === 0}
              onClick={() => onRunGapAnalysis?.(selectedPeers)}
              className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-semibold disabled:opacity-50"
            >
              {runningGap ? 'Comparing...' : 'Run Comparative Gap Analysis'}
            </button>
          </div>

          {peerOptions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400">Compare against:</span>
              {peerOptions.map((peer) => {
                const picked = selectedPeers.includes(peer.id);
                return (
                  <button
                    key={peer.id}
                    type="button"
                    onClick={() => togglePeer(peer.id)}
                    className={`px-2.5 py-1 rounded-lg border text-xs ${
                      picked
                        ? 'bg-brand-600/20 border-brand-500 text-brand-300 font-semibold'
                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {peer.name}
                  </button>
                );
              })}
            </div>
          )}

          {!gapAnalysis || !Array.isArray(gapAnalysis.dimensions) || gapAnalysis.dimensions.length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-400 flex items-center gap-2">
              <Info className="w-4 h-4 text-slate-500 shrink-0" />
              <span>
                {peerOptions.length === 0
                  ? 'Add at least one additional competitor to enable comparative gap analysis.'
                  : 'Click "Run Comparative Gap Analysis" to compare persisted capabilities across competitors.'}
              </span>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-900 text-slate-300">
                  <tr>
                    <th className="p-3 border-b border-slate-800">Dimension</th>
                    <th className="p-3 border-b border-slate-800">{competitor?.name}</th>
                    {(gapAnalysis.comparedCompetitorIds || []).map((pid) => {
                      const peerName = competitorsList.find((c) => c.id === pid)?.name || pid;
                      return (
                        <th key={pid} className="p-3 border-b border-slate-800">{peerName}</th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 bg-slate-950/60">
                  {gapAnalysis.dimensions.map((dim) => {
                    const subjCell = dim.byCompetitor?.[competitor?.id];
                    return (
                      <tr key={dim.dimensionKey}>
                        <td className="p-3 font-semibold text-white align-top">{dim.dimensionLabel}</td>
                        <td className="p-3 text-slate-300 align-top">
                          <span className={`block text-[10px] font-mono mb-1 ${
                            subjCell?.status === 'Unknown / Not Assessed' ? 'text-slate-500' : 'text-emerald-400'
                          }`}>
                            {subjCell?.status || 'Unknown / Not Assessed'}
                          </span>
                          {subjCell?.summary || 'Unknown / Not Assessed'}
                        </td>
                        {(gapAnalysis.comparedCompetitorIds || []).map((pid) => {
                          const pCell = dim.byCompetitor?.[pid];
                          return (
                            <td key={pid} className="p-3 text-slate-300 align-top">
                              <span className={`block text-[10px] font-mono mb-1 ${
                                pCell?.status === 'Unknown / Not Assessed' ? 'text-slate-500' : 'text-sky-400'
                              }`}>
                                {pCell?.status || 'Unknown / Not Assessed'}
                              </span>
                              {pCell?.summary || 'Unknown / Not Assessed'}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
