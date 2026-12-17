import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell, Check, CheckCircle2, XCircle, AlertCircle, RefreshCw, KeyRound, ArrowUpRight
} from 'lucide-react';
import { api } from '../services/api';
import { SeverityBadge } from '../components/EvidenceBadge';

const STATUS_TABS = ['all', 'new', 'acknowledged', 'resolved', 'dismissed'];

function alertStatusBadge(status) {
  switch (status) {
    case 'new':
      return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
    case 'acknowledged':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    case 'resolved':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    default:
      return 'bg-slate-800 text-slate-400 border-slate-700';
  }
}

export default function Alerts() {
  const [alerts, setAlerts] = useState([]);
  const [competitors, setCompetitors] = useState([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [competitorFilter, setCompetitorFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [updatingId, setUpdatingId] = useState(null);
  const [selectedAlert, setSelectedAlert] = useState(null);
  const [statusNoteInput, setStatusNoteInput] = useState('');

  const [needsAuth, setNeedsAuth] = useState(false);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [pendingTransition, setPendingTransition] = useState(null);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [alertsRes, compsRes] = await Promise.all([
        api.listAlerts({
          ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
          ...(competitorFilter ? { competitorId: competitorFilter } : {}),
          limit: 100
        }),
        api.getCompetitors().catch(() => ({ data: [] }))
      ]);
      const list = Array.isArray(alertsRes?.data) ? alertsRes.data : [];
      setAlerts(list);
      setCompetitors(Array.isArray(compsRes?.data) ? compsRes.data : []);
      setSelectedAlert((prev) => {
        if (prev) {
          return list.find((a) => a.id === prev.id) || list[0] || null;
        }
        return list[0] || null;
      });
    } catch (err) {
      setError(err.message || 'Unable to load early-warning alerts.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, competitorFilter]);

  useEffect(() => {
    loadInbox();
  }, [loadInbox]);

  const handleTransition = async (alertId, nextStatus, note = null) => {
    setUpdatingId(alertId);
    setError(null);
    try {
      await api.getAuthSession().catch(() => {});
      await api.updateAlertStatus(alertId, nextStatus, note);
      setStatusNoteInput('');
      setPendingTransition(null);
      await loadInbox();
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setNeedsAuth(true);
        setPendingTransition({ alertId, nextStatus, note });
      }
      setError(err.message || 'Failed to update alert status.');
    } finally {
      setUpdatingId(null);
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
      if (pendingTransition) {
        await handleTransition(pendingTransition.alertId, pendingTransition.nextStatus, pendingTransition.note);
      }
    } catch (err) {
      setError(err.message || 'Failed to authenticate admin session.');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-slate-800">
        <div>
          <div className="flex items-center space-x-2 text-xs font-semibold text-brand-400 uppercase tracking-widest mb-1">
            <Bell className="w-4 h-4" />
            <span>Early-Warning Inbox</span>
          </div>
          <h1 className="text-3xl font-extrabold text-white tracking-tight">
            Competitive Intelligence Alerts
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Deduplicated high-signal alerts persisted from research runs and threat evaluations.
          </p>
        </div>

        <button
          onClick={loadInbox}
          className="self-start md:self-auto flex items-center space-x-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Inbox</span>
        </button>
      </div>

      {/* Filters */}
      <div className="glass-panel rounded-2xl p-4 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition-colors ${
                statusFilter === tab
                  ? 'bg-brand-600 text-white'
                  : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <select
          value={competitorFilter}
          onChange={(e) => setCompetitorFilter(e.target.value)}
          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
        >
          <option value="">All Competitors</option>
          {competitors.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
          <button onClick={loadInbox} className="px-3 py-1 rounded-lg bg-rose-500/20 text-rose-100 font-semibold">
            Retry
          </button>
        </div>
      )}

      {needsAuth && (
        <form onSubmit={handleUnlockAndRetry} className="glass-panel rounded-2xl p-4 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex items-center space-x-2 text-xs text-amber-300 font-semibold shrink-0">
            <KeyRound className="w-4 h-4" />
            <span>Admin Session Required to Update Alerts:</span>
          </div>
          <input
            type="password"
            autoComplete="off"
            value={adminKeyInput}
            onChange={(e) => setAdminKeyInput(e.target.value)}
            placeholder="Enter server ADMIN_API_KEY..."
            className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
          />
          <button
            type="submit"
            disabled={!adminKeyInput.trim()}
            className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50"
          >
            Unlock & Apply Update
          </button>
        </form>
      )}

      {/* Main Split View */}
      {loading ? (
        <div className="py-16 text-center text-slate-400 text-xs">Loading early-warning alerts...</div>
      ) : alerts.length === 0 ? (
        <div className="glass-panel rounded-2xl p-12 text-center text-slate-400 space-y-2">
          <Bell className="w-9 h-9 mx-auto text-slate-600" />
          <h3 className="text-base font-bold text-white">No alerts match the selected filter.</h3>
          <p className="text-xs text-slate-500">
            Alerts are created automatically when research runs or multi-agent analyses identify significant verified competitor signals.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Alert List */}
          <div className="lg:col-span-2 space-y-3">
            {alerts.map((alert) => {
              const isSelected = selectedAlert?.id === alert.id;
              const compLabel = alert.competitor?.name || alert.competitorId;
              return (
                <div
                  key={alert.id}
                  onClick={() => setSelectedAlert(alert)}
                  className={`glass-panel rounded-2xl p-4 border cursor-pointer transition-colors space-y-2 ${
                    isSelected
                      ? 'border-brand-500/70 bg-slate-900/90'
                      : 'border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-brand-300 bg-brand-950/60 px-2 py-0.5 rounded border border-brand-800/50">
                        {compLabel}
                      </span>
                      <SeverityBadge severity={alert.severity} />
                      <span className="text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                        {alert.category}
                      </span>
                    </div>
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-mono uppercase ${alertStatusBadge(alert.status)}`}>
                      {alert.status}
                    </span>
                  </div>

                  <h3 className="text-sm font-bold text-white">{alert.title}</h3>
                  <p className="text-xs text-slate-300 line-clamp-2">{alert.description}</p>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
                    <span>Detected {new Date(alert.createdAt).toLocaleString()}</span>
                    {typeof alert.priorityScore === 'number' && (
                      <span className="font-mono text-slate-400">Priority: {Math.round(alert.priorityScore)}/100</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Inspector Pane */}
          {selectedAlert && (
            <div className="glass-panel rounded-2xl p-5 border border-slate-800 space-y-4 h-fit sticky top-24">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <h3 className="text-sm font-bold text-white">Alert Details</h3>
                <Link
                  to={`/competitors/${selectedAlert.competitor?.id || selectedAlert.competitorId}`}
                  className="inline-flex items-center gap-1 text-xs text-brand-400 hover:text-brand-300 font-semibold"
                >
                  <span>Open Profile</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <div className="space-y-2 text-xs">
                <div className="font-bold text-white text-sm">{selectedAlert.title}</div>
                <p className="text-slate-300 leading-relaxed">{selectedAlert.description}</p>
              </div>

              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-[11px] space-y-1 text-slate-400 font-mono">
                <div>Status: <span className="text-slate-200">{selectedAlert.status}</span></div>
                <div>Severity: <span className="text-slate-200">{selectedAlert.severity}</span></div>
                <div>Events: {selectedAlert.supportingEventIds?.join(', ') || 'None'}</div>
                <div>Sources: {selectedAlert.supportingSourceIds?.join(', ') || 'None'}</div>
                {selectedAlert.statusNote && (
                  <div className="font-sans text-slate-300 pt-1">
                    Note: {selectedAlert.statusNote}
                  </div>
                )}
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-800">
                <input
                  type="text"
                  value={statusNoteInput}
                  onChange={(e) => setStatusNoteInput(e.target.value)}
                  placeholder="Optional review note..."
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
                />

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={updatingId === selectedAlert.id || selectedAlert.status === 'acknowledged'}
                    onClick={() => handleTransition(selectedAlert.id, 'acknowledged', statusNoteInput || null)}
                    className="flex items-center justify-center gap-1 px-2.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-semibold disabled:opacity-40"
                  >
                    <Check className="w-3.5 h-3.5" /> Ack
                  </button>
                  <button
                    type="button"
                    disabled={updatingId === selectedAlert.id || selectedAlert.status === 'resolved'}
                    onClick={() => handleTransition(selectedAlert.id, 'resolved', statusNoteInput || null)}
                    className="flex items-center justify-center gap-1 px-2.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold disabled:opacity-40"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> Resolve
                  </button>
                  <button
                    type="button"
                    disabled={updatingId === selectedAlert.id || selectedAlert.status === 'dismissed'}
                    onClick={() => handleTransition(selectedAlert.id, 'dismissed', statusNoteInput || null)}
                    className="flex items-center justify-center gap-1 px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-semibold disabled:opacity-40"
                  >
                    <XCircle className="w-3.5 h-3.5" /> Dismiss
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
