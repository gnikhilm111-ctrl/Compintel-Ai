import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { GitCompare, AlertCircle, KeyRound, Info, ShieldCheck, AlertTriangle } from 'lucide-react';
import { api } from '../services/api';

export default function Comparison() {
  const [competitors, setCompetitors] = useState([]);
  const [subjectId, setSubjectId] = useState('');
  const [peerIds, setPeerIds] = useState([]);
  const [gapResult, setGapResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(null);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [adminKeyInput, setAdminKeyInput] = useState('');

  useEffect(() => {
    setLoading(true);
    api.getCompetitors()
      .then((res) => {
        const list = Array.isArray(res?.data) ? res.data : [];
        setCompetitors(list);
        if (list.length > 0) {
          setSubjectId(list[0].id);
          setPeerIds(list.slice(1, 4).map((c) => c.id));
        }
      })
      .catch((err) => setError(err.message || 'Unable to load competitors.'))
      .finally(() => setLoading(false));
  }, []);

  const togglePeer = (id) => {
    setPeerIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const executeComparison = async () => {
    if (!subjectId) return;
    setRunning(true);
    setError(null);
    try {
      await api.getAuthSession().catch(() => {});
      const res = await api.runGapAnalysis({
        subjectCompetitorId: subjectId,
        comparedCompetitorIds: peerIds.filter((id) => id !== subjectId)
      });
      setGapResult(res.data || null);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setNeedsAuth(true);
      }
      setError(err.message || 'Failed to execute comparative strategic gap analysis.');
    } finally {
      setRunning(false);
    }
  };

  const handleUnlockAndRetry = async (e) => {
    e.preventDefault();
    if (!adminKeyInput.trim()) return;
    const key = adminKeyInput.trim();
    setAdminKeyInput('');
    try {
      await api.loginAdminSession(key);
      setNeedsAuth(false);
      await executeComparison();
    } catch (err) {
      setError(err.message || 'Failed to authenticate admin session.');
    }
  };

  const subjectComp = competitors.find((c) => c.id === subjectId);
  const peersAvailable = competitors.filter((c) => c.id !== subjectId);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="pb-5 border-b border-slate-800">
        <div className="flex items-center space-x-2 text-xs font-semibold text-brand-400 uppercase tracking-widest mb-1">
          <GitCompare className="w-4 h-4" />
          <span>Competitive Matrix</span>
        </div>
        <h1 className="text-3xl font-extrabold text-white tracking-tight">
          Strategic Gap Analysis & Comparison
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Compare a target entity against selected peers across 8 intelligence dimensions. Missing data is marked Unknown / Not Assessed and never interpreted as weakness.
        </p>
      </div>

      {loading ? (
        <div className="py-12 text-center text-xs text-slate-400">Loading tracked competitors...</div>
      ) : competitors.length < 2 ? (
        <div className="glass-panel rounded-2xl p-10 text-center space-y-3 text-slate-400">
          <Info className="w-8 h-8 mx-auto text-slate-600" />
          <p className="text-sm font-bold text-white">At least two competitors are required for comparison.</p>
          <Link to="/" className="inline-block px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold">
            Add Competitors on Dashboard
          </Link>
        </div>
      ) : (
        <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Subject Competitor / Focus</label>
              <select
                value={subjectId}
                onChange={(e) => {
                  const next = e.target.value;
                  setSubjectId(next);
                  setPeerIds((prev) => prev.filter((id) => id !== next));
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
              >
                {competitors.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Peers to Compare</label>
              <div className="flex flex-wrap gap-1.5">
                {peersAvailable.map((peer) => {
                  const picked = peerIds.includes(peer.id);
                  return (
                    <button
                      key={peer.id}
                      type="button"
                      onClick={() => togglePeer(peer.id)}
                      className={`px-2.5 py-1.5 rounded-lg border text-xs ${
                        picked
                          ? 'bg-brand-600/20 border-brand-500 text-brand-300 font-semibold'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                      }`}
                    >
                      {peer.name}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex md:justify-end">
              <button
                type="button"
                disabled={running || peerIds.filter((id) => id !== subjectId).length === 0}
                onClick={executeComparison}
                className="px-5 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-semibold disabled:opacity-50"
              >
                {running ? 'Running Comparison...' : 'Run Comparative Analysis'}
              </button>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {needsAuth && (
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
            Unlock & Compare
          </button>
        </form>
      )}

      {gapResult && (
        <div className="space-y-6">
          {/* Limitations banner */}
          {gapResult.limitations?.length > 0 && (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-slate-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                {gapResult.limitations.map((l, idx) => <div key={idx}>{l}</div>)}
              </div>
            </div>
          )}

          {/* 8-Dimension Matrix */}
          {Array.isArray(gapResult.dimensions) && gapResult.dimensions.length > 0 && (
            <div className="glass-panel rounded-2xl overflow-x-auto border border-slate-800">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-900 text-slate-300">
                  <tr>
                    <th className="p-3.5 border-b border-slate-800">Dimension</th>
                    <th className="p-3.5 border-b border-slate-800">{subjectComp?.name || gapResult.subjectCompetitorId}</th>
                    {(gapResult.comparedCompetitorIds || []).map((pid) => (
                      <th key={pid} className="p-3.5 border-b border-slate-800">
                        {competitors.find((c) => c.id === pid)?.name || pid}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 bg-slate-950/70">
                  {gapResult.dimensions.map((dim) => {
                    const subjCell = dim.byCompetitor?.[gapResult.subjectCompetitorId];
                    return (
                      <tr key={dim.dimensionKey}>
                        <td className="p-3.5 font-semibold text-white align-top">{dim.dimensionLabel}</td>
                        <td className="p-3.5 text-slate-300 align-top">
                          <span className={`block text-[10px] font-mono mb-1 ${subjCell?.status === 'Unknown / Not Assessed' ? 'text-slate-500' : 'text-emerald-400'}`}>
                            {subjCell?.status || 'Unknown / Not Assessed'}
                          </span>
                          {subjCell?.summary || 'Unknown / Not Assessed'}
                        </td>
                        {(gapResult.comparedCompetitorIds || []).map((pid) => {
                          const pCell = dim.byCompetitor?.[pid];
                          return (
                            <td key={pid} className="p-3.5 text-slate-300 align-top">
                              <span className={`block text-[10px] font-mono mb-1 ${pCell?.status === 'Unknown / Not Assessed' ? 'text-slate-500' : 'text-sky-400'}`}>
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

          {/* Strengths / Differentiation / Gaps / Research Gaps */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-2.5 text-xs">
              <div className="flex items-center gap-2 font-bold text-white text-sm">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <span>Comparative Strengths & Differentiation</span>
              </div>
              {[...(gapResult.comparativeStrengths || []), ...(gapResult.differentiationAreas || [])].length === 0 ? (
                <p className="text-slate-400">No verified differentiation advantages established yet.</p>
              ) : (
                [...(gapResult.comparativeStrengths || []), ...(gapResult.differentiationAreas || [])].map((item, idx) => (
                  <div key={idx} className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                    <div className="font-semibold text-emerald-300">{item.dimension}</div>
                    <p className="text-slate-300">{item.observation || item.note}</p>
                    <div className="text-[10px] font-mono text-slate-500">Refs: {item.supportingEventIds?.join(', ') || 'None'}</div>
                  </div>
                ))
              )}
            </div>

            <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-2.5 text-xs">
              <div className="font-bold text-white text-sm">Competitive & Research Gaps</div>
              {gapResult.competitiveGaps?.length === 0 && gapResult.researchGaps?.length === 0 ? (
                <p className="text-slate-400">No documented gaps identified.</p>
              ) : (
                <div className="space-y-2">
                  {(gapResult.competitiveGaps || []).map((g, idx) => (
                    <div key={idx} className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                      <div className="font-semibold text-amber-300">{g.dimension}</div>
                      <p className="text-slate-300">{g.gap}</p>
                    </div>
                  ))}
                  {gapResult.researchGaps?.length > 0 && (
                    <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 text-slate-400 space-y-1">
                      <span className="font-semibold text-slate-300 block">Dimensions Needing Research:</span>
                      <ul className="list-disc list-inside space-y-0.5">
                        {gapResult.researchGaps.slice(0, 8).map((rg, idx) => <li key={idx}>{rg}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
