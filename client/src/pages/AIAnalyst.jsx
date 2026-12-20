import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import {
  Sparkles, Send, BrainCircuit, Bot, User, ChevronRight, RefreshCw, KeyRound, AlertCircle
} from 'lucide-react';
import { api } from '../services/api';
import IntelligenceReportPanel from '../components/IntelligenceReportPanel';

export default function AIAnalyst() {
  const [searchParams] = useSearchParams();
  const initialComp = searchParams.get('competitor') || '';

  const [mode, setMode] = useState('orchestrator'); // 'orchestrator' | 'chat'
  const [competitors, setCompetitors] = useState([]);
  const [loadingCompetitors, setLoadingCompetitors] = useState(true);
  const [competitorFilter, setCompetitorFilter] = useState(initialComp);

  // Orchestrator state
  const [runningMultiAgent, setRunningMultiAgent] = useState(false);
  const [multiAgentReport, setMultiAgentReport] = useState(null);
  const [multiAgentStatuses, setMultiAgentStatuses] = useState(null);
  const [previousRuns, setPreviousRuns] = useState([]);
  const [loadingPreviousRun, setLoadingPreviousRun] = useState(false);
  const [orchestratorError, setOrchestratorError] = useState(null);
  const [needsAdminSession, setNeedsAdminSession] = useState(false);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [lastPayload, setLastPayload] = useState(null);
  const [pendingChatMessage, setPendingChatMessage] = useState(null);

  // Chat state
  const [inputMessage, setInputMessage] = useState('');
  const [messages, setMessages] = useState([
    {
      id: 'msg-init',
      sender: 'agent',
      text: 'Hello! I am CompIntel AI Strategy Analyst. Ask questions grounded strictly in persisted PostgreSQL competitor events and retrieved Hindsight context.',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      memoryContext: []
    }
  ]);
  const [chatLoading, setChatLoading] = useState(false);
  const messagesEndRef = useRef(null);

  useEffect(() => {
    setLoadingCompetitors(true);
    api.getCompetitors()
      .then((res) => {
        const list = Array.isArray(res?.data) ? res.data : [];
        setCompetitors(list);
        if (!initialComp && list.length > 0) {
          setCompetitorFilter(list[0].id);
        }
      })
      .catch((err) => console.error('Failed to load competitors:', err))
      .finally(() => setLoadingCompetitors(false));
  }, [initialComp]);

  useEffect(() => {
    if (!competitorFilter) {
      setPreviousRuns([]);
      return;
    }
    api.getCompetitorAnalysisRuns(competitorFilter)
      .then((res) => setPreviousRuns(Array.isArray(res?.data) ? res.data : []))
      .catch(() => setPreviousRuns([]));
  }, [competitorFilter]);

  useEffect(() => {
    if (mode === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, chatLoading, mode]);

  const selectedCompetitor = useMemo(
    () => competitors.find((c) => c.id === competitorFilter) || null,
    [competitors, competitorFilter]
  );

  const presetQueries = useMemo(() => {
    if (competitors.length === 0) {
      return [
        'Summarize all recent verified competitive intelligence events.',
        'What strategic gaps exist across tracked companies?'
      ];
    }
    const primary = selectedCompetitor || competitors[0];
    const secondary = competitors.find((c) => c.id !== primary.id);
    return [
      `Summarize recent verified product and pricing moves by ${primary.name}.`,
      ...(secondary ? [`Compare ${primary.name} and ${secondary.name} based on persisted events.`] : []),
      `Identify key competitive threats and unknowns for ${primary.name}.`
    ];
  }, [competitors, selectedCompetitor]);

  const handleRunMultiAgent = async (payload) => {
    if (!competitorFilter) return;
    setRunningMultiAgent(true);
    setOrchestratorError(null);
    setLastPayload(payload);
    try {
      await api.getAuthSession().catch(() => {});
      const res = await api.runMultiAgentAnalysis({
        competitorId: competitorFilter,
        ...payload
      });
      setMultiAgentReport(res.data?.report || null);
      setMultiAgentStatuses(res.data?.agentStatuses || null);
      const runsRes = await api.getCompetitorAnalysisRuns(competitorFilter).catch(() => ({ data: [] }));
      setPreviousRuns(Array.isArray(runsRes?.data) ? runsRes.data : []);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setNeedsAdminSession(true);
      }
      setOrchestratorError(err.message || 'Multi-agent analysis failed.');
    } finally {
      setRunningMultiAgent(false);
    }
  };

  const handleUnlockAndRetry = async (e) => {
    e.preventDefault();
    if (!adminKeyInput.trim()) return;
    const key = adminKeyInput.trim();
    setAdminKeyInput('');
    setOrchestratorError(null);
    try {
      await api.loginAdminSession(key);
      setNeedsAdminSession(false);
      if (lastPayload) {
        await handleRunMultiAgent(lastPayload);
      }
    } catch (err) {
      setOrchestratorError(err.message || 'Admin authentication failed.');
    }
  };

  const handleSelectPreviousRun = async (runId) => {
    setLoadingPreviousRun(true);
    setOrchestratorError(null);
    try {
      const res = await api.getAnalysisRunById(runId);
      if (res.data?.finalReport) {
        setMultiAgentReport(res.data.finalReport);
        setMultiAgentStatuses(res.data.finalReport.agentStatuses || null);
      }
    } catch (err) {
      setOrchestratorError(err.message || 'Failed to load persisted report.');
    } finally {
      setLoadingPreviousRun(false);
    }
  };

  const handleSendMessage = async (textToSend = null) => {
    const text = textToSend || inputMessage;
    if (!text.trim() || chatLoading) return;

    const userMsg = {
      id: `user-${Date.now()}`,
      sender: 'user',
      text,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    setMessages((prev) => [...prev, userMsg]);
    if (!textToSend) setInputMessage('');
    setChatLoading(true);

    try {
      await api.getAuthSession().catch(() => {});
      const res = await api.sendChatMessage({
        message: text,
        competitorId: competitorFilter || null,
        history: messages.map((m) => ({ role: m.sender, content: m.text }))
      });

      setNeedsAdminSession(false);
      setPendingChatMessage(null);
      setMessages((prev) => [...prev, {
        id: `agent-${Date.now()}`,
        sender: 'agent',
        text: res.reply,
        provider: res.provider,
        memoryContext: Array.isArray(res.memoryContext) ? res.memoryContext : [],
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      }]);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setNeedsAdminSession(true);
        setPendingChatMessage(text);
      }
      setMessages((prev) => [...prev, {
        id: `err-${Date.now()}`,
        sender: 'agent',
        text: `Agent Execution Error: ${err.message || 'Failed to generate analysis.'}`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      }]);
    } finally {
      setChatLoading(false);
    }
  };

  const handleUnlockChatAndRetry = async (e) => {
    e.preventDefault();
    if (!adminKeyInput.trim()) return;
    const key = adminKeyInput.trim();
    setAdminKeyInput('');
    try {
      await api.loginAdminSession(key);
      setNeedsAdminSession(false);
      if (pendingChatMessage) {
        const retryText = pendingChatMessage;
        setPendingChatMessage(null);
        await handleSendMessage(retryText);
      }
    } catch (err) {
      setMessages((prev) => [...prev, {
        id: `err-${Date.now()}`,
        sender: 'agent',
        text: `Admin Authentication Error: ${err.message || 'Invalid credentials.'}`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      }]);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-800">
        <div>
          <div className="flex items-center space-x-2 text-xs font-semibold text-brand-400 uppercase tracking-widest mb-1">
            <Sparkles className="w-4 h-4" />
            <span>Evidence-First AI Analyst</span>
          </div>
          <h1 className="text-3xl font-extrabold text-white tracking-tight">
            Intelligence Analyst Workspace
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Run coordinated multi-agent intelligence reports or ask targeted questions backed by persisted competitor records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center space-x-2 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-xl text-xs">
            <span className="text-slate-400 font-semibold">Target Competitor:</span>
            <select
              value={competitorFilter}
              onChange={(e) => {
                setCompetitorFilter(e.target.value);
                setMultiAgentReport(null);
                setMultiAgentStatuses(null);
              }}
              className="bg-transparent text-slate-200 focus:outline-none font-medium cursor-pointer"
            >
              {competitors.length === 0 ? (
                <option value="" className="bg-slate-900">No competitors tracked</option>
              ) : (
                competitors.map((c) => (
                  <option key={c.id} value={c.id} className="bg-slate-900">{c.name}</option>
                ))
              )}
            </select>
          </div>

          <div className="flex bg-slate-900 p-1 rounded-xl border border-slate-800 text-xs">
            <button
              type="button"
              onClick={() => setMode('orchestrator')}
              className={`px-3 py-1.5 rounded-lg font-semibold ${
                mode === 'orchestrator' ? 'bg-brand-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Multi-Agent Report
            </button>
            <button
              type="button"
              onClick={() => setMode('chat')}
              className={`px-3 py-1.5 rounded-lg font-semibold ${
                mode === 'chat' ? 'bg-brand-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Interactive Q&amp;A
            </button>
          </div>
        </div>
      </div>

      {loadingCompetitors ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-xs text-slate-400">
          Loading tracked competitors...
        </div>
      ) : competitors.length === 0 ? (
        <div className="glass-panel rounded-2xl p-8 text-center space-y-3 text-xs text-slate-400">
          <p className="text-sm font-bold text-white">No competitors tracked yet.</p>
          <p>Add a competitor on the Dashboard before running multi-agent intelligence workflows.</p>
          <Link to="/" className="inline-block px-4 py-2 rounded-xl bg-brand-600 text-white font-semibold">
            Go to Dashboard
          </Link>
        </div>
      ) : null}

      {mode === 'orchestrator' && selectedCompetitor && (
        <div className="space-y-4">
          {orchestratorError && (
            <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{orchestratorError}</span>
            </div>
          )}

          {needsAdminSession && (
            <form onSubmit={handleUnlockAndRetry} className="glass-panel rounded-2xl p-4 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center gap-3">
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
                className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
              />
              <button type="submit" disabled={!adminKeyInput.trim()} className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold">
                Unlock & Run Analysis
              </button>
            </form>
          )}

          <IntelligenceReportPanel
            competitor={selectedCompetitor}
            running={runningMultiAgent}
            onRunAnalysis={handleRunMultiAgent}
            activeReport={multiAgentReport}
            agentStatuses={multiAgentStatuses}
            previousRuns={previousRuns}
            onSelectPreviousRun={handleSelectPreviousRun}
            loadingPreviousRun={loadingPreviousRun}
          />
        </div>
      )}

      {mode === 'chat' && (
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          <div className="lg:col-span-3 glass-panel rounded-2xl border border-slate-800 flex flex-col h-[620px] overflow-hidden">
            <div className="flex-1 p-6 overflow-y-auto space-y-6">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex items-start space-x-3 ${
                    msg.sender === 'user' ? 'flex-row-reverse space-x-reverse' : ''
                  }`}
                >
                  <div
                    className={`p-2.5 rounded-xl shrink-0 ${
                      msg.sender === 'user'
                        ? 'bg-brand-600 text-white'
                        : 'bg-slate-800 text-brand-300 border border-slate-700'
                    }`}
                  >
                    {msg.sender === 'user' ? <User className="w-5 h-5" /> : <Bot className="w-5 h-5" />}
                  </div>

                  <div
                    className={`max-w-2xl rounded-2xl p-4 text-xs sm:text-sm leading-relaxed ${
                      msg.sender === 'user'
                        ? 'bg-brand-600/90 text-white rounded-tr-none'
                        : 'bg-slate-900/90 text-slate-200 border border-slate-800 rounded-tl-none'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5 text-[11px] opacity-75">
                      <span className="font-bold">
                        {msg.sender === 'user' ? 'Analyst' : 'CompIntel AI Agent'}
                      </span>
                      <span>{msg.timestamp}</span>
                    </div>

                    <div className="max-w-none text-xs sm:text-sm whitespace-pre-line">
                      {msg.text}
                    </div>

                    {msg.memoryContext?.length > 0 && (
                      <div className="mt-3 pt-2 border-t border-slate-800 text-[11px] text-brand-300">
                        <span className="font-bold block mb-1">
                          Consulted Events ({msg.memoryContext.length}):
                        </span>
                        <div className="space-y-1">
                          {msg.memoryContext.map((m, idx) => (
                            <div key={idx} className="bg-slate-950/60 p-1.5 rounded border border-slate-800 text-slate-300 flex items-center justify-between gap-2">
                              <span className="truncate"><strong>{m.competitorName}:</strong> {m.title}</span>
                              {m.sourceUrl && (
                                <a href={m.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-brand-400 underline shrink-0">
                                  Source
                                </a>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {msg.provider && (
                      <div className="mt-2 text-[10px] text-slate-500 font-mono">
                        Engine: {msg.provider}
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {chatLoading && (
                <div className="flex items-center space-x-3 text-xs text-slate-400">
                  <div className="p-2 rounded-xl bg-slate-800 text-brand-400 animate-spin">
                    <RefreshCw className="w-4 h-4" />
                  </div>
                  <span>Querying persisted PostgreSQL events &amp; Hindsight memory...</span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>

            <div className="p-4 bg-slate-950 border-t border-slate-800 space-y-3">
              {needsAdminSession && (
                <form onSubmit={handleUnlockChatAndRetry} className="p-3 rounded-xl bg-slate-900 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center gap-2.5">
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
                    disabled={!adminKeyInput.trim()}
                    className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    Unlock &amp; Send
                  </button>
                </form>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSendMessage();
                }}
                className="flex items-center space-x-3"
              >
                <input
                  type="text"
                  placeholder="Ask about verified competitor moves, pricing changes, or strategic patterns..."
                  value={inputMessage}
                  onChange={(e) => setInputMessage(e.target.value)}
                  disabled={chatLoading}
                  className="flex-1 bg-slate-900 border border-slate-700/80 rounded-xl px-4 py-3 text-xs sm:text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-brand-500"
                />
                <button
                  type="submit"
                  disabled={chatLoading || !inputMessage.trim()}
                  className="flex items-center space-x-2 px-5 py-3 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-semibold text-xs disabled:opacity-50 shrink-0"
                >
                  <span>Analyze</span>
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>
          </div>

          <div className="space-y-4">
            <div className="glass-panel rounded-2xl p-5 border border-slate-800">
              <div className="flex items-center space-x-2 text-xs font-bold text-white mb-3">
                <Sparkles className="w-4 h-4 text-amber-400" />
                <span>Suggested Prompts</span>
              </div>
              <div className="space-y-2">
                {presetQueries.map((query, idx) => (
                  <button
                    key={idx}
                    onClick={() => handleSendMessage(query)}
                    disabled={chatLoading}
                    className="w-full text-left p-3 rounded-xl bg-slate-900/80 hover:bg-slate-800 border border-slate-800 hover:border-brand-500/40 text-xs text-slate-300 hover:text-white transition-all flex items-start justify-between group"
                  >
                    <span className="leading-normal">{query}</span>
                    <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-brand-400 shrink-0 mt-0.5 ml-1" />
                  </button>
                ))}
              </div>
            </div>

            <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-2">
              <div className="flex items-center space-x-2 text-xs font-bold text-brand-300">
                <BrainCircuit className="w-4 h-4" />
                <span>Evidence Provenance</span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Every response is strictly grounded in persisted PostgreSQL events and isolated Hindsight memory records without inventing missing facts.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
