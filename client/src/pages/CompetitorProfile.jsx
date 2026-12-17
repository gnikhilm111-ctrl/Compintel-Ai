import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  Cpu, Layers, MapPin, Users, DollarSign, Calendar, Sparkles, Database,
  ArrowLeft, Globe, CheckCircle2, AlertCircle, KeyRound, Pencil, Trash2, ExternalLink, Activity
} from 'lucide-react';
import { api } from '../services/api';
import EventCard from '../components/EventCard';
import CompetitorModal from '../components/CompetitorModal';
import IntelligenceReportPanel from '../components/IntelligenceReportPanel';
import StrategicIntelligenceTabs from '../components/StrategicIntelligenceTabs';

export default function CompetitorProfile() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [competitor, setCompetitor] = useState(null);
  const [competitorsList, setCompetitorsList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState(null);

  // AI Battle Card state
  const [aiReport, setAiReport] = useState(null);
  const [generatingReport, setGeneratingReport] = useState(false);

  // Live Research & Management state
  const [researching, setResearching] = useState(false);
  const [researchResult, setResearchResult] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [needsAdminSession, setNeedsAdminSession] = useState(false);
  const [pendingAuthAction, setPendingAuthAction] = useState('research');
  const [pendingAuthData, setPendingAuthData] = useState(null);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Multi-Agent Intelligence Workflow state
  const [runningMultiAgent, setRunningMultiAgent] = useState(false);
  const [multiAgentReport, setMultiAgentReport] = useState(null);
  const [multiAgentStatuses, setMultiAgentStatuses] = useState(null);
  const [previousAnalysisRuns, setPreviousAnalysisRuns] = useState([]);
  const [loadingPreviousRun, setLoadingPreviousRun] = useState(false);
  const [lastIntelligencePayload, setLastIntelligencePayload] = useState(null);
  const [strategicOverview, setStrategicOverview] = useState(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [updatingAlertId, setUpdatingAlertId] = useState(null);
  const [runningGap, setRunningGap] = useState(false);

  const fetchProfileData = useCallback(async () => {
    setLoading(true);
    setFetchError(null);
    setCompetitor(null);

    try {
      const allComps = await api.getCompetitors().catch(() => ({ data: [] }));
      const list = Array.isArray(allComps?.data) ? allComps.data : [];
      setCompetitorsList(list);

      const targetId = id || list[0]?.id;
      if (!targetId) {
        setCompetitor(null);
        return;
      }

      setLoadingOverview(true);
      const [compRes, runsRes, overviewRes] = await Promise.all([
        api.getCompetitorById(targetId),
        api.getCompetitorAnalysisRuns(targetId).catch(() => ({ data: [] })),
        api.getCompetitorStrategicOverview(targetId).catch(() => ({ data: null }))
      ]);
      setCompetitor(compRes.data || null);
      const prevRuns = Array.isArray(runsRes?.data) ? runsRes.data : [];
      setPreviousAnalysisRuns(prevRuns);
      setStrategicOverview(overviewRes?.data || null);
      setLoadingOverview(false);
    } catch (err) {
      setLoadingOverview(false);
      console.error('Failed to fetch competitor details:', err);
      if (err.status !== 404) {
        setFetchError(err.message || 'Failed to load competitor profile.');
      }
      api.getCompetitors()
        .then((res) => setCompetitorsList(Array.isArray(res?.data) ? res.data : []))
        .catch(() => {});
    } finally {
      setLoading(false);
    }
  }, [id]);

  // Reset AI reports and research output whenever route param `id` changes
  useEffect(() => {
    setAiReport(null);
    setResearchResult(null);
    setMultiAgentReport(null);
    setMultiAgentStatuses(null);
    setActionError(null);
    setNeedsAdminSession(false);
    setConfirmDelete(false);
    setAdminKeyInput('');
    fetchProfileData();
  }, [fetchProfileData]);

  const handleGenerateBattleCard = async () => {
    if (!competitor) return;
    setGeneratingReport(true);
    setActionError(null);
    try {
      await api.getAuthSession().catch(() => {});
      const res = await api.getStrategyAnalysis({
        query: `Generate executive competitive battle card and counter-tactics for ${competitor.name}`,
        competitorId: competitor.id
      });
      setNeedsAdminSession(false);
      setAiReport(res.data?.analysis || 'No intelligence data available yet.');
    } catch (err) {
      console.error('Failed to generate battle card:', err);
      if (err.status === 401 || err.status === 403) {
        setPendingAuthAction('battlecard');
        setPendingAuthData(null);
        setNeedsAdminSession(true);
      }
      setActionError(err.message || 'Failed to generate competitive battle card.');
    } finally {
      setGeneratingReport(false);
    }
  };

  const handleRunLiveResearch = async () => {
    if (!competitor) return;
    setResearching(true);
    setResearchResult(null);
    setActionError(null);
    try {
      await api.getAuthSession().catch(() => {});
      const res = await api.runLiveResearch(competitor.id);
      setResearchResult(res.data || null);
      if ((res.data?.newEventsIndexed ?? 0) > 0) {
        await fetchProfileData();
      }
    } catch (err) {
      console.error('Failed to execute live research:', err);
      if (err.status === 401 || err.status === 403) {
        setPendingAuthAction('research');
        setNeedsAdminSession(true);
      }
      setActionError(err.message || 'Failed to execute live research workflow.');
    } finally {
      setResearching(false);
    }
  };

  const handleDeleteCompetitor = async () => {
    if (!competitor) return;
    setDeleting(true);
    setActionError(null);
    try {
      await api.getAuthSession().catch(() => {});
      await api.deleteCompetitor(competitor.id);
      navigate('/');
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setPendingAuthAction('delete');
        setNeedsAdminSession(true);
      }
      setActionError(err.message || 'Failed to delete competitor.');
    } finally {
      setDeleting(false);
    }
  };

  const handleRunMultiAgentAnalysis = async (payload) => {
    if (!competitor) return;
    setRunningMultiAgent(true);
    setLastIntelligencePayload(payload);
    setActionError(null);
    try {
      await api.getAuthSession().catch(() => {});
      const res = await api.runMultiAgentAnalysis({
        competitorId: competitor.id,
        ...payload
      });
      setMultiAgentReport(res.data?.report || null);
      setMultiAgentStatuses(res.data?.agentStatuses || null);
      await fetchProfileData();
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setPendingAuthAction('intelligence');
        setNeedsAdminSession(true);
      }
      setActionError(err.message || 'Multi-agent intelligence workflow failed.');
    } finally {
      setRunningMultiAgent(false);
    }
  };

  const handleUpdateAlertStatus = async (alertId, nextStatus) => {
    setUpdatingAlertId(alertId);
    setActionError(null);
    try {
      await api.getAuthSession().catch(() => {});
      await api.updateAlertStatus(alertId, nextStatus);
      await fetchProfileData();
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setPendingAuthAction('alert');
        setPendingAuthData({ alertId, nextStatus });
        setNeedsAdminSession(true);
      }
      setActionError(err.message || 'Failed to update alert status.');
    } finally {
      setUpdatingAlertId(null);
    }
  };

  const handleRunGapAnalysis = async (comparedIds) => {
    if (!competitor) return;
    setRunningGap(true);
    setActionError(null);
    try {
      await api.getAuthSession().catch(() => {});
      const res = await api.runGapAnalysis({
        subjectCompetitorId: competitor.id,
        comparedCompetitorIds: comparedIds
      });
      if (res?.data) {
        setStrategicOverview((prev) => ({
          ...(prev || {}),
          gapAnalyses: [res.data, ...(prev?.gapAnalyses || [])]
        }));
      }
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setPendingAuthAction('gap');
        setPendingAuthData(comparedIds);
        setNeedsAdminSession(true);
      }
      setActionError(err.message || 'Failed to run comparative strategic gap analysis.');
    } finally {
      setRunningGap(false);
    }
  };

  const handleSelectPreviousRun = async (runId) => {
    setLoadingPreviousRun(true);
    setActionError(null);
    try {
      const res = await api.getAnalysisRunById(runId);
      const run = res.data;
      if (run?.finalReport) {
        setMultiAgentReport(run.finalReport);
        setMultiAgentStatuses(run.finalReport.agentStatuses || null);
      }
    } catch (err) {
      setActionError(err.message || 'Failed to load previous intelligence report.');
    } finally {
      setLoadingPreviousRun(false);
    }
  };

  const handleUnlockAndRetryResearch = async (e) => {
    e.preventDefault();
    if (!adminKeyInput.trim()) return;
    const key = adminKeyInput.trim();
    setAdminKeyInput('');
    setActionError(null);
    try {
      await api.loginAdminSession(key);
      setNeedsAdminSession(false);
      if (pendingAuthAction === 'delete') {
        await handleDeleteCompetitor();
      } else if (pendingAuthAction === 'intelligence' && lastIntelligencePayload) {
        await handleRunMultiAgentAnalysis(lastIntelligencePayload);
      } else if (pendingAuthAction === 'battlecard') {
        await handleGenerateBattleCard();
      } else if (pendingAuthAction === 'gap') {
        await handleRunGapAnalysis(Array.isArray(pendingAuthData) ? pendingAuthData : []);
      } else if (pendingAuthAction === 'alert' && pendingAuthData?.alertId) {
        await handleUpdateAlertStatus(pendingAuthData.alertId, pendingAuthData.nextStatus);
      } else {
        await handleRunLiveResearch();
      }
    } catch (err) {
      setActionError(err.message || 'Failed to authenticate admin session.');
    }
  };

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-16 text-center text-slate-400">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-500 mx-auto mb-3" />
        <p className="text-xs font-semibold">Retrieving Competitor Intelligence Profile...</p>
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-16 text-center space-y-3">
        <AlertCircle className="w-10 h-10 text-rose-400 mx-auto" />
        <h2 className="text-xl font-bold text-white">Unable to Load Competitor Profile</h2>
        <p className="text-slate-400 text-xs">{fetchError}</p>
        <div className="flex justify-center space-x-3 pt-2">
          <button
            onClick={fetchProfileData}
            className="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold"
          >
            Retry
          </button>
          <button
            onClick={() => navigate('/')}
            className="px-4 py-2 rounded-xl bg-slate-800 text-slate-200 text-xs font-semibold"
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  if (!competitor) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-16 text-center space-y-4">
        <h2 className="text-xl font-bold text-white">
          {id ? 'Competitor Profile Not Found' : 'No Competitors Tracked Yet'}
        </h2>
        <p className="text-slate-400 text-xs">
          {id
            ? `No data indexed for competitor ID '${id}'.`
            : 'Add a real competitor from the Dashboard to start persistent intelligence tracking.'}
        </p>
        {competitorsList.length > 0 && (
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            {competitorsList.map((c) => (
              <Link
                key={c.id}
                to={`/competitors/${c.id}`}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-brand-600 text-xs font-semibold text-slate-200 transition-colors"
              >
                View {c.name}
              </Link>
            ))}
          </div>
        )}
        <div>
          <button
            onClick={() => navigate('/')}
            className="px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold"
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8 animate-fadeIn">

      {/* Top Selector & Back Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <button
          onClick={() => navigate('/')}
          className="flex items-center space-x-2 text-xs font-semibold text-slate-400 hover:text-white transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Overview</span>
        </button>

        {/* Competitor Target Switcher */}
        <div className="flex flex-wrap items-center gap-2 bg-slate-900/90 p-1.5 rounded-xl border border-slate-800">
          <span className="text-xs text-slate-400 font-semibold px-2">Switch Target:</span>
          {competitorsList.map((c) => (
            <Link
              key={c.id}
              to={`/competitors/${c.id}`}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                c.id === competitor.id
                  ? 'bg-brand-600 text-white shadow-md shadow-brand-600/30'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              {c.name}
            </Link>
          ))}
        </div>
      </div>

      {/* Main Profile Header */}
      <div className="glass-panel rounded-3xl p-6 sm:p-8 border border-slate-800 relative overflow-hidden bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-6">

          <div className="space-y-3 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold px-3 py-1 rounded-full bg-brand-500/20 text-brand-300 border border-brand-500/30">
                {competitor.category}
              </span>
              <span className="text-xs font-bold px-3 py-1 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/30">
                Threat Index: {competitor.threatScore}/100 ({competitor.threatLevel})
              </span>
              {competitor.isDemo && (
                <span className="text-xs font-bold px-3 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  Demo Profile
                </span>
              )}
            </div>

            <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">
              {competitor.name}
            </h1>

            {competitor.tagline && (
              <p className="text-base text-slate-300 font-medium">
                {competitor.tagline}
              </p>
            )}

            {competitor.description && (
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                {competitor.description}
              </p>
            )}

            {/* Quick Meta (only shown when fields exist) */}
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400 pt-2">
              {competitor.website && (
                <a
                  href={competitor.website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 text-brand-400 hover:text-brand-300 underline"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  {competitor.website}
                </a>
              )}
              {competitor.headquarters && (
                <span className="flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-brand-400" />
                  {competitor.headquarters}
                </span>
              )}
              {competitor.employees && (
                <span className="flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-brand-400" />
                  {competitor.employees} Employees
                </span>
              )}
              {competitor.funding && (
                <span className="flex items-center gap-1.5">
                  <DollarSign className="w-3.5 h-3.5 text-brand-400" />
                  {competitor.funding}
                </span>
              )}
              {competitor.founded && (
                <span className="flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-brand-400" />
                  Founded {competitor.founded}
                </span>
              )}
            </div>
          </div>

          {/* Action Buttons */}
          <div className="shrink-0 flex flex-col space-y-3">
            <button
              onClick={handleRunLiveResearch}
              disabled={researching}
              className="flex items-center justify-center space-x-2 px-5 py-3 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-semibold text-xs shadow-xl shadow-emerald-600/25 transition-all transform hover:-translate-y-0.5 disabled:opacity-50"
            >
              <Globe className={`w-4 h-4 ${researching ? 'animate-spin' : ''}`} />
              <span>{researching ? 'Checking Public Signals...' : 'Run Live Web Research'}</span>
            </button>

            <button
              onClick={handleGenerateBattleCard}
              disabled={generatingReport}
              className="flex items-center justify-center space-x-2 px-5 py-3 rounded-2xl bg-gradient-to-r from-brand-600 to-indigo-600 hover:from-brand-500 hover:to-indigo-500 text-white font-semibold text-xs shadow-xl shadow-brand-600/30 transition-all transform hover:-translate-y-0.5 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              <span>{generatingReport ? 'Generating...' : 'Generate Executive Battle Card'}</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                onClick={() => setIsEditModalOpen(true)}
                className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold transition-colors"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Edit</span>
              </button>

              {confirmDelete ? (
                <button
                  onClick={handleDeleteCompetitor}
                  disabled={deleting}
                  className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{deleting ? 'Deleting...' : 'Confirm Delete'}</span>
                </button>
              ) : (
                <button
                  onClick={() => setConfirmDelete(true)}
                  className="flex-1 flex items-center justify-center space-x-1.5 px-3 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-semibold transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              )}
            </div>
          </div>

        </div>
      </div>

      {/* Action Error Banner */}
      {actionError && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs flex items-center space-x-2">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Server-managed HttpOnly Admin Session Unlock Prompt */}
      {needsAdminSession && (
        <form onSubmit={handleUnlockAndRetryResearch} className="glass-panel rounded-2xl p-4 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex items-center space-x-2 text-xs text-amber-300 font-semibold shrink-0">
            <KeyRound className="w-4 h-4" />
            <span>Admin Session Required:</span>
          </div>
          <input
            type="password"
            autoComplete="off"
            placeholder="Enter server ADMIN_API_KEY to unlock session..."
            value={adminKeyInput}
            onChange={(e) => setAdminKeyInput(e.target.value)}
            className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
          />
          <button
            type="submit"
            disabled={!adminKeyInput.trim() || researching || deleting || runningMultiAgent || generatingReport || runningGap}
            className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50 shrink-0"
          >
            {pendingAuthAction === 'delete'
              ? 'Unlock & Delete'
              : pendingAuthAction === 'intelligence'
                ? 'Unlock & Run Intelligence'
                : pendingAuthAction === 'battlecard'
                  ? 'Unlock & Generate Battle Card'
                  : pendingAuthAction === 'gap'
                    ? 'Unlock & Run Gap Analysis'
                    : pendingAuthAction === 'alert'
                      ? 'Unlock & Update Alert'
                      : 'Unlock & Run Research'}
          </button>
        </form>
      )}

      {/* Live Research Results Feedback Card */}
      {researchResult && (
        <div className={`glass-panel rounded-2xl p-6 border bg-slate-950 ${
          researchResult.newEventsIndexed > 0 ? 'border-emerald-500/40' : 'border-amber-500/40'
        }`}>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center space-x-3">
              <div className={`p-2 rounded-xl border ${
                researchResult.newEventsIndexed > 0
                  ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                  : 'bg-amber-500/20 text-amber-400 border-amber-500/30'
              }`}>
                {researchResult.newEventsIndexed > 0
                  ? <CheckCircle2 className="w-5 h-5" />
                  : <AlertCircle className="w-5 h-5" />}
              </div>
              <div>
                <h3 className="text-base font-bold text-white">
                  Live Research Status for {researchResult.searchedCompetitor}
                </h3>
                <p className="text-xs text-slate-400">
                  {researchResult.message || 'Research workflow finished.'}
                </p>
              </div>
            </div>

            <span className="text-xs font-mono px-3 py-1 rounded-full bg-slate-900 text-slate-300 border border-slate-700">
              +{researchResult.newEventsIndexed ?? 0} New Events Indexed
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block font-medium">Sources Discovered:</span>
              <span className="text-base font-bold text-slate-200">{researchResult.sourcesDiscovered ?? 0}</span>
            </div>

            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block font-medium">Pages Fetched:</span>
              <span className="text-base font-bold text-indigo-300">{researchResult.sourcesFetched ?? 0}</span>
            </div>

            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block font-medium">New Events Indexed:</span>
              <span className="text-base font-bold text-emerald-400">{researchResult.newEventsIndexed ?? 0}</span>
            </div>

            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block font-medium">Duplicates Prevented:</span>
              <span className="text-base font-bold text-slate-300">{researchResult.skippedDuplicatesCount ?? 0}</span>
            </div>
          </div>
        </div>
      )}

      {/* Coordinated Multi-Agent Intelligence Panel */}
      <IntelligenceReportPanel
        competitor={competitor}
        running={runningMultiAgent}
        onRunAnalysis={handleRunMultiAgentAnalysis}
        activeReport={multiAgentReport}
        agentStatuses={multiAgentStatuses}
        previousRuns={previousAnalysisRuns}
        onSelectPreviousRun={handleSelectPreviousRun}
        loadingPreviousRun={loadingPreviousRun}
      />

      {/* Phase 5 Strategic Intelligence & Decision Support Tabs */}
      <StrategicIntelligenceTabs
        competitor={competitor}
        competitorsList={competitorsList}
        overview={strategicOverview}
        activeReport={multiAgentReport}
        loadingOverview={loadingOverview}
        onUpdateAlertStatus={handleUpdateAlertStatus}
        updatingAlertId={updatingAlertId}
        onRunGapAnalysis={handleRunGapAnalysis}
        runningGap={runningGap}
      />

      {/* Generated Battle Card Output */}
      {aiReport && (
        <div className="glass-panel rounded-2xl p-6 border border-brand-500/40 bg-slate-950">
          <div className="flex items-center space-x-2 mb-3">
            <Sparkles className="w-5 h-5 text-brand-400" />
            <h3 className="text-base font-bold text-white">
              AI Competitive Battle Card ({competitor.name})
            </h3>
          </div>
          <div className="max-w-none text-xs leading-relaxed text-slate-300 bg-slate-900/80 p-5 rounded-xl border border-slate-800 whitespace-pre-line">
            {aiReport}
          </div>
        </div>
      )}

      {/* Tech Stack & Key Strategy Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="glass-panel rounded-2xl p-6 border border-slate-800 space-y-4">
          <div className="flex items-center space-x-2">
            <Cpu className="w-5 h-5 text-brand-400" />
            <h3 className="text-base font-bold text-white">Tech Stack & Infrastructure</h3>
          </div>

          <div className="flex flex-wrap gap-2">
            {competitor.techStack?.map((tech, idx) => (
              <span
                key={idx}
                className="px-3 py-1.5 rounded-xl bg-slate-900 text-slate-200 text-xs font-semibold border border-slate-800"
              >
                {tech}
              </span>
            ))}
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-6 border border-slate-800 space-y-4">
          <div className="flex items-center space-x-2">
            <Layers className="w-5 h-5 text-indigo-400" />
            <h3 className="text-base font-bold text-white">Strategic Focus Pillars</h3>
          </div>

          <ul className="space-y-2">
            {competitor.strategicFocus?.map((pillar, idx) => (
              <li key={idx} className="flex items-start space-x-2 text-xs text-slate-300">
                <span className="w-1.5 h-1.5 rounded-full bg-brand-400 shrink-0 mt-1.5" />
                <span>{pillar}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Competitor Specific Event Memory Timeline */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-xl font-bold text-white">
              Hindsight Memory Stream for {competitor.name}
            </h3>
            <p className="text-xs text-slate-400">
              Chronological timeline of indexed strategic events ({competitor.events?.length || 0} memory nodes)
            </p>
          </div>
        </div>

        {!competitor.events || competitor.events.length === 0 ? (
          <div className="glass-panel rounded-2xl p-8 text-center text-slate-400 space-y-2">
            <Database className="w-8 h-8 mx-auto text-slate-600" />
            <p className="text-sm font-semibold text-white">No intelligence data available yet.</p>
            <p className="text-xs text-slate-500">
              No memory events have been indexed for {competitor.name}.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {competitor.events.map((evt) => (
              <EventCard key={evt.id} event={evt} />
            ))}
          </div>
        )}
      </div>

      {/* Persisted Research Run History */}
      {Array.isArray(competitor.researchRuns) && competitor.researchRuns.length > 0 && (
        <div className="glass-panel rounded-2xl p-6 border border-slate-800 space-y-4">
          <div className="flex items-center space-x-2">
            <Activity className="w-5 h-5 text-emerald-400" />
            <h3 className="text-base font-bold text-white">Persisted Research History</h3>
          </div>
          <div className="space-y-2">
            {competitor.researchRuns.map((run) => (
              <div
                key={run.id}
                className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-900/70 border border-slate-800 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                    {run.status}
                  </span>
                  <span className="text-slate-400">
                    {run.provider || 'unconfigured'} • {run.startedAt ? new Date(run.startedAt).toLocaleString() : 'N/A'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-slate-300">
                  <span>Discovered: {run.sourcesDiscovered ?? 0}</span>
                  <span>Fetched: {run.pagesFetched ?? 0}</span>
                  <span>Robots-blocked: {run.sourcesBlockedByRobots ?? 0}</span>
                  <span className="text-emerald-400 font-semibold">+{run.newEventsIndexed ?? 0} indexed</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <CompetitorModal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        initialData={competitor}
        onSaved={() => {
          fetchProfileData();
        }}
      />

    </div>
  );
}
