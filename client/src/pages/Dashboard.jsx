import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Users, Database, TrendingUp, Sparkles,
  ArrowRight, ShieldAlert, RefreshCw, Plus, AlertCircle, Building2,
  Bell, Activity, BrainCircuit, ShieldCheck, ArrowUpRight, KeyRound
} from 'lucide-react';
import { api } from '../services/api';
import CompetitorCard from '../components/CompetitorCard';
import CompetitorModal from '../components/CompetitorModal';
import EventCard from '../components/EventCard';
import NewEventModal from '../components/NewEventModal';
import { SeverityBadge } from '../components/EvidenceBadge';

export default function Dashboard() {
  const [stats, setStats] = useState(null);
  const [competitors, setCompetitors] = useState([]);
  const [recentEvents, setRecentEvents] = useState([]);
  const [intelOverview, setIntelOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isCompetitorModalOpen, setIsCompetitorModalOpen] = useState(false);
  const [quickAIAnalysis, setQuickAIAnalysis] = useState(null);
  const [analyzingAI, setAnalyzingAI] = useState(false);
  const [aiError, setAiError] = useState(null);
  const [needsAdminUnlock, setNeedsAdminUnlock] = useState(false);
  const [adminKeyInput, setAdminKeyInput] = useState('');

  const loadData = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [statsRes, compRes, eventsRes, intelRes] = await Promise.all([
        api.getDashboardStats(),
        api.getCompetitors(),
        api.getEvents({ limit: 4 }),
        api.getIntelligenceDashboard().catch(() => ({ data: null }))
      ]);

      setStats(statsRes.data ?? null);
      setCompetitors(Array.isArray(compRes.data) ? compRes.data : []);
      setRecentEvents(Array.isArray(eventsRes.data) ? eventsRes.data : []);
      setIntelOverview(intelRes?.data ?? null);
    } catch (err) {
      console.error('Failed to load dashboard data:', err);
      setLoadError(err.message || 'Unable to load dashboard intelligence data from the backend.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const onExpired = () => setNeedsAdminUnlock(true);
    window.addEventListener('compintel:session-expired', onExpired);
    return () => window.removeEventListener('compintel:session-expired', onExpired);
  }, []);

  const handleGenerateAISummary = async () => {
    setAnalyzingAI(true);
    setAiError(null);
    try {
      await api.getAuthSession().catch(() => {});
      const res = await api.getStrategyAnalysis({
        query: 'Summarize top market shifts and threat vectors across tracked competitors.'
      });
      setNeedsAdminUnlock(false);
      setQuickAIAnalysis(res.data?.analysis || 'No intelligence data available yet.');
    } catch (err) {
      console.error('Failed to run AI summary:', err);
      if (err.status === 401 || err.status === 403) {
        setNeedsAdminUnlock(true);
      }
      setAiError(err.message || 'Failed to run strategy analysis.');
    } finally {
      setAnalyzingAI(false);
    }
  };

  const handleUnlockAndRunBriefing = async (e) => {
    e.preventDefault();
    if (!adminKeyInput.trim()) return;
    const key = adminKeyInput.trim();
    setAdminKeyInput('');
    setAiError(null);
    try {
      await api.loginAdminSession(key);
      setNeedsAdminUnlock(false);
      await handleGenerateAISummary();
    } catch (err) {
      setAiError(err.message || 'Admin authentication failed.');
    }
  };

  const cov = intelOverview?.evidenceCoverage;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-6 border-b border-slate-800">
        <div>
          <div className="flex items-center space-x-2 text-xs font-semibold text-brand-400 uppercase tracking-widest mb-1">
            <Sparkles className="w-4 h-4" />
            <span>Competitive Intelligence Console</span>
          </div>
          <h1 className="text-3xl font-extrabold text-white tracking-tight">
            Unified Intelligence Dashboard
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Persisted PostgreSQL landscape tracking competitor movements, threats, opportunities, research coverage, and early-warning alerts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={loadData}
            className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            title="Refresh Data"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <button
            onClick={() => setIsCompetitorModalOpen(true)}
            className="flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-100 text-xs font-semibold transition-all"
          >
            <Building2 className="w-4 h-4 text-brand-400" />
            <span>Add Competitor</span>
          </button>

          <button
            onClick={() => setIsModalOpen(true)}
            className="flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-semibold transition-all"
          >
            <Plus className="w-4 h-4" />
            <span>Index Event</span>
          </button>
        </div>
      </div>

      {/* API Error Banner */}
      {loadError && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            onClick={loadData}
            className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-panel rounded-2xl p-5 border border-slate-800 flex items-center space-x-4">
          <div className="p-3 rounded-xl bg-brand-600/20 text-brand-400 border border-brand-500/30">
            <Users className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs text-slate-400 font-medium">Tracked Competitors</span>
            <div className="text-2xl font-black text-white">
              {loading ? '—' : (stats?.totalCompetitors ?? competitors.length)}
            </div>
            <span className="text-[11px] text-slate-500">PostgreSQL Canonical Entities</span>
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-5 border border-slate-800 flex items-center space-x-4">
          <div className="p-3 rounded-xl bg-indigo-600/20 text-indigo-400 border border-indigo-500/30">
            <Database className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs text-slate-400 font-medium">Indexed Events & Sources</span>
            <div className="text-2xl font-black text-white">
              {loading ? '—' : (stats?.totalMemoryEvents ?? 0)}
            </div>
            <span className="text-[11px] text-slate-400">
              {cov ? `${cov.totalSources} source URLs stored` : 'Persisted Intelligence'}
            </span>
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-5 border border-slate-800 flex items-center space-x-4">
          <div className="p-3 rounded-xl bg-emerald-600/20 text-emerald-400 border border-emerald-500/30">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs text-slate-400 font-medium">Full-Page Evidence Coverage</span>
            <div className="text-2xl font-black text-emerald-400">
              {loading ? '—' : (cov ? `${cov.fullPage}/${cov.totalEvents}` : '0/0')}
            </div>
            <span className="text-[11px] text-slate-400">
              {cov ? `${cov.snippetOnly} snippet • ${cov.unverified} unverified` : 'No events yet'}
            </span>
          </div>
        </div>

        <Link to="/alerts" className="glass-panel glass-panel-hover rounded-2xl p-5 border border-slate-800 flex items-center space-x-4">
          <div className="p-3 rounded-xl bg-rose-600/20 text-rose-400 border border-rose-500/30">
            <Bell className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs text-slate-400 font-medium">Open Alerts Inbox</span>
            <div className="text-2xl font-black text-rose-400">
              {loading ? '—' : (intelOverview?.openAlertsCount ?? 0)}
            </div>
            <span className="text-[11px] text-slate-400">
              {stats?.criticalThreatsCount ? `${stats.criticalThreatsCount} critical events` : 'Review early warnings'}
            </span>
          </div>
        </Link>
      </div>

      {/* Unified Strategic Landscape Grid: Alerts + Movements + Threats/Opportunities */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* High-Priority Alerts */}
        <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
            <div className="flex items-center space-x-2">
              <Bell className="w-4 h-4 text-rose-400" />
              <h2 className="text-sm font-bold text-white">High-Priority Alerts</h2>
            </div>
            <Link to="/alerts" className="text-xs text-brand-400 hover:text-brand-300 font-semibold">
              Manage Inbox
            </Link>
          </div>
          {loading ? (
            <p className="text-xs text-slate-400 py-4">Loading alerts...</p>
          ) : !intelOverview?.highPriorityAlerts?.length ? (
            <p className="text-xs text-slate-400 py-4">No early-warning alerts triggered yet.</p>
          ) : (
            <div className="space-y-2.5">
              {intelOverview.highPriorityAlerts.slice(0, 4).map((alert) => (
                <Link
                  key={alert.id}
                  to="/alerts"
                  className="block p-3 rounded-xl bg-slate-900/80 border border-slate-800 hover:border-slate-700 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-brand-300">{alert.competitorName}</span>
                    <SeverityBadge severity={alert.severity} />
                  </div>
                  <div className="font-semibold text-white line-clamp-1">{alert.title}</div>
                  <div className="text-[11px] text-slate-400 uppercase font-mono">Status: {alert.status}</div>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Recent Competitor Movements */}
        <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
            <div className="flex items-center space-x-2">
              <TrendingUp className="w-4 h-4 text-brand-400" />
              <h2 className="text-sm font-bold text-white">Recent Competitor Movements</h2>
            </div>
            <Link to="/compare" className="text-xs text-brand-400 hover:text-brand-300 font-semibold">
              Compare Peers
            </Link>
          </div>
          {loading ? (
            <p className="text-xs text-slate-400 py-4">Loading movements...</p>
          ) : !intelOverview?.recentMovements?.length ? (
            <p className="text-xs text-slate-400 py-4">No competitor movements persisted yet. Run Multi-Agent Intelligence on a competitor.</p>
          ) : (
            <div className="space-y-2.5">
              {intelOverview.recentMovements.slice(0, 4).map((mv) => (
                <Link
                  key={mv.id}
                  to={`/competitors/${mv.competitorId}`}
                  className="block p-3 rounded-xl bg-slate-900/80 border border-slate-800 hover:border-slate-700 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-brand-300">{mv.competitorName}</span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300">{mv.category}</span>
                  </div>
                  <div className="font-semibold text-white line-clamp-1">{mv.newState}</div>
                  <p className="text-[11px] text-slate-400 line-clamp-2">{mv.whyItMatters}</p>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Top Threats & Opportunities */}
        <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
            <div className="flex items-center space-x-2">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-bold text-white">Priority Threats & Opportunities</h2>
            </div>
            <Link to="/analyst" className="text-xs text-brand-400 hover:text-brand-300 font-semibold">
              Open Analyst
            </Link>
          </div>
          {loading ? (
            <p className="text-xs text-slate-400 py-4">Loading strategic assessments...</p>
          ) : !intelOverview?.topThreats?.length && !intelOverview?.topOpportunities?.length ? (
            <p className="text-xs text-slate-400 py-4">Insufficient data: run multi-agent intelligence to rank threats & opportunities.</p>
          ) : (
            <div className="space-y-2.5">
              {(intelOverview.topThreats || []).slice(0, 2).map((t) => (
                <Link
                  key={t.id}
                  to={`/competitors/${t.competitorId}`}
                  className="block p-3 rounded-xl bg-slate-900/80 border border-rose-500/20 hover:border-rose-500/40 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono uppercase text-rose-400">Threat • {t.competitorName}</span>
                    <span className="text-[10px] font-mono text-slate-400">Score: {t.priorityScore ?? 'N/A'}</span>
                  </div>
                  <div className="font-semibold text-white line-clamp-1">{t.title}</div>
                </Link>
              ))}
              {(intelOverview.topOpportunities || []).slice(0, 2).map((o) => (
                <Link
                  key={o.id}
                  to={`/competitors/${o.competitorId}`}
                  className="block p-3 rounded-xl bg-slate-900/80 border border-emerald-500/20 hover:border-emerald-500/40 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono uppercase text-emerald-400">Opportunity ({o.classification}) • {o.competitorName}</span>
                    <span className="text-[10px] font-mono text-slate-400">Score: {o.priorityScore ?? 'N/A'}</span>
                  </div>
                  <div className="font-semibold text-white line-clamp-1">{o.title}</div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Latest Intelligence Analyses & Research Runs Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-3">
          <div className="flex items-center space-x-2 border-b border-slate-800 pb-2.5">
            <BrainCircuit className="w-4 h-4 text-brand-400" />
            <h2 className="text-sm font-bold text-white">Latest Multi-Agent Intelligence Analyses</h2>
          </div>
          {!intelOverview?.recentAnalyses?.length ? (
            <p className="text-xs text-slate-400 py-3">No multi-agent analyses recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {intelOverview.recentAnalyses.slice(0, 4).map((run) => (
                <Link
                  key={run.id}
                  to={`/competitors/${run.competitorId}`}
                  className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-900/70 border border-slate-800 hover:border-slate-700 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-white truncate">{run.competitorName}: {run.objective}</div>
                    <div className="text-[11px] text-slate-400">
                      Scope: {run.scope} • {new Date(run.startedAt).toLocaleString()}
                    </div>
                  </div>
                  <span className={`px-2 py-0.5 rounded font-mono text-[10px] shrink-0 ${
                    run.status === 'completed' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'
                  }`}>
                    {run.status}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-3">
          <div className="flex items-center space-x-2 border-b border-slate-800 pb-2.5">
            <Activity className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-bold text-white">Recent Live Research Activity</h2>
          </div>
          {!intelOverview?.recentResearchRuns?.length ? (
            <p className="text-xs text-slate-400 py-3">No live web research runs recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {intelOverview.recentResearchRuns.slice(0, 4).map((rr) => (
                <Link
                  key={rr.id}
                  to={`/competitors/${rr.competitorId}`}
                  className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-900/70 border border-slate-800 hover:border-slate-700 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-white truncate">{rr.competitorName} ({rr.provider || 'unconfigured'})</div>
                    <div className="text-[11px] text-slate-400">
                      {rr.sourcesDiscovered} sources • {rr.pagesFetched} fetched • +{rr.newEventsIndexed} events
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px] shrink-0">
                    {rr.status}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Quick Evidence Briefing */}
      <div className="glass-panel rounded-2xl p-5 border border-brand-500/30 bg-slate-950/90">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-3">
          <div className="flex items-center space-x-3">
            <div className="p-2 rounded-lg bg-brand-500/20 text-brand-300">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Executive Evidence Briefing</h3>
              <p className="text-xs text-slate-400">Quick synthesis across all tracked PostgreSQL events.</p>
            </div>
          </div>

          <button
            onClick={handleGenerateAISummary}
            disabled={analyzingAI}
            className="flex items-center space-x-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-brand-300 text-xs font-semibold border border-brand-500/30 transition-all shrink-0 disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{analyzingAI ? 'Synthesizing...' : 'Run Briefing'}</span>
          </button>
        </div>

        {aiError && (
          <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs mb-3">
            {aiError}
          </div>
        )}

        {needsAdminUnlock && (
          <form onSubmit={handleUnlockAndRunBriefing} className="mb-3 p-3 rounded-xl bg-slate-900/90 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center gap-2.5">
            <div className="flex items-center space-x-2 text-xs text-amber-300 font-semibold shrink-0">
              <KeyRound className="w-4 h-4" />
              <span>Admin Session Required:</span>
            </div>
            <input
              type="password"
              autoComplete="off"
              value={adminKeyInput}
              onChange={(e) => setAdminKeyInput(e.target.value)}
              placeholder="Enter server ADMIN_API_KEY..."
              className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
            />
            <button
              type="submit"
              disabled={!adminKeyInput.trim() || analyzingAI}
              className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50"
            >
              Unlock &amp; Run Briefing
            </button>
          </form>
        )}

        {quickAIAnalysis && (
          <div className="max-w-none text-xs leading-relaxed text-slate-300 bg-slate-900/80 p-4 rounded-xl border border-slate-800 whitespace-pre-line">
            {quickAIAnalysis}
          </div>
        )}
      </div>

      {/* Tracked Competitors Grid */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-bold text-white">Tracked Market Competitors</h2>
            <p className="text-xs text-slate-400">Persisted profiles & signal telemetry</p>
          </div>
          {competitors.length >= 2 && (
            <Link to="/compare" className="flex items-center space-x-1 text-xs font-semibold text-brand-400 hover:text-brand-300">
              <span>Compare Competitors</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          )}
        </div>

        {loading ? (
          <div className="glass-panel rounded-2xl p-8 text-center text-xs text-slate-400">
            Loading tracked competitors...
          </div>
        ) : competitors.length === 0 ? (
          <div className="glass-panel rounded-2xl p-8 text-center text-xs text-slate-400 space-y-3">
            <p className="text-sm font-semibold text-white">No competitors tracked yet.</p>
            <p>Add a real competitor to track live web signals, pricing shifts, and events in PostgreSQL.</p>
            <button
              onClick={() => setIsCompetitorModalOpen(true)}
              className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-semibold"
            >
              <Building2 className="w-4 h-4" />
              <span>Add First Competitor</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {competitors.map((comp) => (
              <CompetitorCard key={comp.id} competitor={comp} />
            ))}
          </div>
        )}
      </div>

      {/* Recent Persisted Event Stream */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-bold text-white">Recent Competitive Events</h2>
            <p className="text-xs text-slate-400">Latest indexed signals across tracked companies</p>
          </div>

          <Link
            to="/timeline"
            className="flex items-center space-x-1 text-xs font-semibold text-brand-400 hover:text-brand-300 transition-colors"
          >
            <span>View Full Timeline</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        {loading ? (
          <div className="glass-panel rounded-2xl p-8 text-center text-xs text-slate-400">
            Loading recent intelligence events...
          </div>
        ) : recentEvents.length === 0 ? (
          <div className="glass-panel rounded-2xl p-8 text-center text-slate-400 space-y-2">
            <Database className="w-8 h-8 mx-auto text-slate-600" />
            <p className="text-sm font-semibold text-white">No intelligence data available yet.</p>
            <p className="text-xs text-slate-500">
              Use &quot;Index Event&quot; or run live web research inside a competitor profile.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {recentEvents.map((evt) => (
              <EventCard key={evt.id} event={evt} />
            ))}
          </div>
        )}
      </div>

      <CompetitorModal
        isOpen={isCompetitorModalOpen}
        onClose={() => setIsCompetitorModalOpen(false)}
        onSaved={() => loadData()}
      />

      <NewEventModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        competitors={competitors}
        onEventAdded={(newEvent) => {
          if (newEvent) {
            setRecentEvents((prev) => [newEvent, ...prev.slice(0, 3)]);
          }
          loadData();
        }}
      />
    </div>
  );
}
