import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Search, Calendar, Database, Plus, RefreshCw,
  Sparkles, DollarSign, Cpu, Wrench, UserPlus, Handshake,
  Megaphone, MessageSquare, Compass, ExternalLink, X, AlertCircle, KeyRound
} from 'lucide-react';
import { api, isValidHttpUrl } from '../services/api';
import NewEventModal from '../components/NewEventModal';
import { EvidenceQualityBadge, SeverityBadge } from '../components/EvidenceBadge';

function isNewlyDiscoveredHistorical(evt) {
  const occurrence = evt.eventDate || evt.publicationDate;
  if (!occurrence) return true;
  if (!evt.detectedAt) return false;
  const diffDays = (Date.parse(evt.detectedAt) - Date.parse(occurrence)) / 86_400_000;
  return Number.isFinite(diffDays) && diffDays > 45;
}

export default function Timeline() {
  const [events, setEvents] = useState([]);
  const [competitors, setCompetitors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Filter States
  const [selectedCompetitor, setSelectedCompetitor] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [evidenceFilter, setEvidenceFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [limit, setLimit] = useState(50);

  // AI Analysis State
  const [aiAnalysis, setAiAnalysis] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [showAnalysisPanel, setShowAnalysisPanel] = useState(false);
  const [needsAdminSession, setNeedsAdminSession] = useState(false);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [authError, setAuthError] = useState(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const activeRequestRef = useRef(null);

  const categories = [
    { name: 'Pricing', icon: DollarSign, color: 'text-emerald-400 bg-emerald-950/60 border-emerald-800' },
    { name: 'Product', icon: Cpu, color: 'text-indigo-400 bg-indigo-950/60 border-indigo-800' },
    { name: 'Feature', icon: Wrench, color: 'text-sky-400 bg-sky-950/60 border-sky-800' },
    { name: 'Hiring', icon: UserPlus, color: 'text-amber-400 bg-amber-950/60 border-amber-800' },
    { name: 'Partnership', icon: Handshake, color: 'text-purple-400 bg-purple-950/60 border-purple-800' },
    { name: 'Marketing', icon: Megaphone, color: 'text-rose-400 bg-rose-950/60 border-rose-800' },
    { name: 'Messaging', icon: MessageSquare, color: 'text-pink-400 bg-pink-950/60 border-pink-800' },
    { name: 'Strategy', icon: Compass, color: 'text-cyan-400 bg-cyan-950/60 border-cyan-800' },
  ];

  const getCategoryMeta = (catName) => {
    const found = categories.find((c) => c.name.toLowerCase() === catName?.toLowerCase());
    return found || { name: catName || 'General', icon: Compass, color: 'text-slate-300 bg-slate-900 border-slate-800' };
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    api.getCompetitors()
      .then((res) => setCompetitors(Array.isArray(res?.data) ? res.data : []))
      .catch((err) => console.error('Failed to load competitors:', err));
  }, []);

  const fetchTimelineData = useCallback(async (queryOverride = debouncedQuery) => {
    if (activeRequestRef.current) {
      activeRequestRef.current.abort();
    }
    const controller = new AbortController();
    activeRequestRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const eventsRes = await api.getEvents(
        {
          query: queryOverride,
          competitorId: selectedCompetitor,
          category: selectedCategory,
          limit
        },
        { signal: controller.signal }
      );

      let resultEvents = Array.isArray(eventsRes?.data) ? eventsRes.data : [];

      // Deduplicate defensively by canonical event ID
      const uniqueMap = new Map();
      for (const e of resultEvents) {
        if (e?.id && !uniqueMap.has(e.id)) {
          uniqueMap.set(e.id, e);
        }
      }
      resultEvents = Array.from(uniqueMap.values());

      if (evidenceFilter) {
        resultEvents = resultEvents.filter((e) => {
          const q = e.evidenceQuality || 'unverified';
          return q === evidenceFilter;
        });
      }

      if (startDate) {
        const startMs = new Date(startDate).getTime();
        resultEvents = resultEvents.filter((e) => e.date && new Date(e.date).getTime() >= startMs);
      }
      if (endDate) {
        const endMs = new Date(endDate).getTime();
        resultEvents = resultEvents.filter((e) => e.date && new Date(e.date).getTime() <= endMs);
      }

      resultEvents.sort((a, b) => new Date(b.date || b.detectedAt || 0).getTime() - new Date(a.date || a.detectedAt || 0).getTime());

      if (!controller.signal.aborted) {
        setEvents(resultEvents);
      }
    } catch (err) {
      if (err.name === 'AbortError') return;
      console.error('Failed to fetch timeline data:', err);
      setError(err.message || 'Failed to load timeline events from the backend.');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [debouncedQuery, selectedCompetitor, selectedCategory, evidenceFilter, startDate, endDate, limit]);

  useEffect(() => {
    fetchTimelineData(debouncedQuery);
    return () => {
      if (activeRequestRef.current) {
        activeRequestRef.current.abort();
      }
    };
  }, [fetchTimelineData, debouncedQuery]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (trimmed !== debouncedQuery) {
      setDebouncedQuery(trimmed);
    } else {
      fetchTimelineData(trimmed);
    }
  };

  const handleRunAIAnalysis = async () => {
    setAnalyzing(true);
    setShowAnalysisPanel(true);
    setAuthError(null);
    try {
      await api.getAuthSession().catch(() => {});
      const targetCompName = competitors.find((c) => c.id === selectedCompetitor)?.name || selectedCompetitor || 'all tracked competitors';
      const dateRangeStr = startDate || endDate ? `between ${startDate || 'earliest'} and ${endDate || 'latest'}` : 'across available history';

      const prompt = `Analyze strategic evolution for ${targetCompName} ${dateRangeStr} based strictly on retrieved persisted events.`;

      const res = await api.sendChatMessage({
        message: prompt,
        competitorId: selectedCompetitor || null
      });

      setNeedsAdminSession(false);
      setAiAnalysis({
        reply: res.reply,
        memoriesUsed: res.memoriesUsed || [],
        provider: res.provider
      });
    } catch (err) {
      console.error('Failed to run AI analysis:', err);
      if (err.status === 401 || err.status === 403) {
        setNeedsAdminSession(true);
      }
      setAiAnalysis({
        reply: `Error generating AI analysis: ${err.message}`
      });
    } finally {
      setAnalyzing(false);
    }
  };

  const handleUnlockAndRetryAnalysis = async (e) => {
    e.preventDefault();
    if (!adminKeyInput.trim()) return;
    const key = adminKeyInput.trim();
    setAdminKeyInput('');
    setAuthError(null);
    try {
      await api.loginAdminSession(key);
      setNeedsAdminSession(false);
      await handleRunAIAnalysis();
    } catch (err) {
      setAuthError(err.message || 'Admin authentication failed.');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-slate-800">
        <div>
          <div className="flex items-center space-x-2 text-xs font-semibold text-brand-400 uppercase tracking-widest mb-1">
            <Database className="w-4 h-4" />
            <span>Chronological Intelligence Stream</span>
          </div>
          <h1 className="text-3xl font-extrabold text-white tracking-tight">
            Competitive Events Timeline
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Provenance-tracked chronology distinguishing event occurrence dates from discovery dates and source quality.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={handleRunAIAnalysis}
            className="flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-semibold transition-all"
          >
            <Sparkles className="w-4 h-4" />
            <span>Summarize Filtered Events</span>
          </button>

          <button
            onClick={() => setIsModalOpen(true)}
            className="flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Index Event Node</span>
          </button>
        </div>
      </div>

      {/* Filter Control Bar */}
      <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          <form onSubmit={handleSearchSubmit} className="md:col-span-2 relative flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
              <input
                type="text"
                placeholder="Search title, description, or tags..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl pl-10 pr-4 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-brand-500"
              />
            </div>
            <button
              type="submit"
              className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700 shrink-0"
            >
              Search
            </button>
          </form>

          <select
            value={selectedCompetitor}
            onChange={(e) => setSelectedCompetitor(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2.5 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
          >
            <option value="">All Tracked Competitors</option>
            {competitors.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>

          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2.5 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.name} value={c.name}>{c.name}</option>
            ))}
          </select>

          <select
            value={evidenceFilter}
            onChange={(e) => setEvidenceFilter(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2.5 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
          >
            <option value="">All Evidence Qualities</option>
            <option value="full_page">Full Page Verified</option>
            <option value="manual">Manual w/ Source</option>
            <option value="snippet_only">Snippet Only</option>
            <option value="unverified">Unverified</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-slate-800/80 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-300 font-medium">
            <Calendar className="w-4 h-4 text-slate-500" />
            <span>Date Range:</span>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-200 focus:outline-none"
            />
            <span className="text-slate-500">to</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-200 focus:outline-none"
            />
            {(startDate || endDate) && (
              <button
                onClick={() => { setStartDate(''); setEndDate(''); }}
                className="text-brand-400 hover:text-brand-300 text-[11px] underline ml-1"
              >
                Clear Dates
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {categories.map((cat) => {
              const Icon = cat.icon;
              const isSelected = selectedCategory === cat.name;
              return (
                <button
                  key={cat.name}
                  onClick={() => setSelectedCategory(isSelected ? '' : cat.name)}
                  className={`flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-all ${
                    isSelected
                      ? 'bg-brand-600 text-white border-brand-500'
                      : 'bg-slate-900/80 text-slate-400 hover:text-slate-200 border-slate-800'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{cat.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            onClick={() => fetchTimelineData(debouncedQuery)}
            className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {showAnalysisPanel && (
        <div className="glass-panel rounded-2xl p-6 border border-brand-500/40 bg-slate-950/90 relative">
          <button
            onClick={() => setShowAnalysisPanel(false)}
            className="absolute top-4 right-4 text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="flex items-center space-x-3 mb-4">
            <Sparkles className="w-5 h-5 text-brand-400" />
            <h3 className="text-base font-bold text-white">Timeline Evidence Synthesis</h3>
          </div>
          {analyzing ? (
            <div className="py-6 text-center text-xs text-slate-300">
              <RefreshCw className="w-6 h-6 text-brand-400 animate-spin mx-auto mb-2" />
              Synthesizing persisted timeline events...
            </div>
          ) : (
            <div className="space-y-3">
              {needsAdminSession && (
                <form onSubmit={handleUnlockAndRetryAnalysis} className="p-3 rounded-xl bg-slate-900 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center gap-2.5">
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
                    disabled={!adminKeyInput.trim() || analyzing}
                    className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    Unlock &amp; Summarize
                  </button>
                </form>
              )}
              {authError && (
                <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">
                  {authError}
                </div>
              )}
              <div className="text-xs sm:text-sm leading-relaxed text-slate-200 bg-slate-900/90 p-4 rounded-xl border border-slate-800 whitespace-pre-line">
                {aiAnalysis?.reply}
              </div>
              {aiAnalysis?.provider && (
                <div className="text-[11px] text-slate-500 font-mono">
                  Engine: {aiAnalysis.provider} • Consulted: {aiAnalysis.memoriesUsed?.length || 0} record(s)
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Main Timeline Stream */}
      {loading ? (
        <div className="py-16 text-center text-slate-400 space-y-3">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-500 mx-auto" />
          <p className="text-xs font-semibold">Querying Persisted Timeline Events...</p>
        </div>
      ) : events.length === 0 ? (
        <div className="glass-panel rounded-2xl p-12 text-center text-slate-400 space-y-3">
          <Database className="w-10 h-10 mx-auto text-slate-600" />
          <h3 className="text-base font-bold text-white">No intelligence events match these filters.</h3>
          <p className="text-xs text-slate-500">
            Clear filters, run live web research on a competitor profile, or index a verified event.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="relative pl-4 sm:pl-8 border-l-2 border-slate-800 space-y-6 my-4">
            {events.map((evt, idx) => {
              const catMeta = getCategoryMeta(evt.category);
              const CategoryIcon = catMeta.icon;
              const safeSource = [evt.sourceUrl, evt.source].find((u) => isValidHttpUrl(u)) || null;
              const historicalFlag = isNewlyDiscoveredHistorical(evt);

              return (
                <div key={evt.id || idx} className="relative group">
                  <div className={`absolute -left-[25px] sm:-left-[41px] top-1.5 p-2 rounded-full border shadow-lg ${catMeta.color}`}>
                    <CategoryIcon className="w-4 h-4" />
                  </div>

                  <div className="glass-panel rounded-2xl p-5 border border-slate-800 hover:border-brand-500/40 transition-colors space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/competitors/${evt.competitorId}`}
                          className="font-bold text-xs text-brand-300 bg-brand-950 px-2.5 py-1 rounded-md border border-brand-800/60 hover:text-white"
                        >
                          {evt.competitorName || evt.competitor}
                        </Link>
                        <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${catMeta.color}`}>
                          {evt.category}
                        </span>
                        <SeverityBadge severity={evt.severity} />
                        <EvidenceQualityBadge quality={evt.evidenceQuality} />
                        {historicalFlag && (
                          <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-amber-300 border border-amber-500/30 font-mono">
                            Newly Discovered Historical
                          </span>
                        )}
                      </div>

                      <div className="text-[11px] text-slate-400 font-mono">
                        {evt.eventDate
                          ? `Event: ${evt.eventDate}`
                          : (evt.publicationDate ? `Published: ${evt.publicationDate}` : 'Date: Unspecified')}
                        {evt.detectedAt ? ` • Indexed ${new Date(evt.detectedAt).toLocaleDateString()}` : ''}
                      </div>
                    </div>

                    <h3 className="text-base font-bold text-white">{evt.title}</h3>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      {evt.description || evt.summary}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-800/80 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-slate-500">
                        <span>id: {evt.id}</span>
                        {evt.sourceId && <span>• sourceId: {evt.sourceId}</span>}
                      </div>

                      {safeSource && (
                        <a
                          href={safeSource}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center space-x-1 text-brand-400 hover:text-brand-300 transition-colors text-xs font-semibold"
                        >
                          <span>Verified Source</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {events.length >= limit && limit < 200 && (
            <div className="text-center">
              <button
                type="button"
                onClick={() => setLimit((l) => Math.min(200, l + 50))}
                className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200"
              >
                Load More Events
              </button>
            </div>
          )}
        </div>
      )}

      <NewEventModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        competitors={competitors}
        onEventAdded={() => fetchTimelineData(debouncedQuery)}
      />
    </div>
  );
}
