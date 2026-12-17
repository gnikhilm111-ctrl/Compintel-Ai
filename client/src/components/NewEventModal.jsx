import React, { useEffect, useRef, useState } from 'react';
import { X, Database, CheckCircle, Sparkles, KeyRound } from 'lucide-react';
import { api, isValidHttpUrl } from '../services/api';

const EVENT_CATEGORIES = [
  'Pricing',
  'Product',
  'Feature',
  'Hiring',
  'Partnership',
  'Marketing',
  'Messaging',
  'Strategy',
  'Leadership',
  'Patent',
  'M&A'
];

function getTodayIsoDate() {
  return new Date().toISOString().split('T')[0];
}

function createInitialFormState(defaultCompetitorId = '') {
  return {
    competitorId: defaultCompetitorId,
    title: '',
    summary: '',
    date: getTodayIsoDate(),
    category: 'Product',
    severity: 'HIGH',
    impactScore: 80,
    strategicShift: '',
    tags: '',
    sourceUrl: ''
  };
}

export default function NewEventModal({ isOpen, onClose, competitors = [], onEventAdded }) {
  const [availableCompetitors, setAvailableCompetitors] = useState(competitors);
  const [loadingCompetitors, setLoadingCompetitors] = useState(false);
  const [formData, setFormData] = useState(() => createInitialFormState(competitors[0]?.id || ''));

  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState(null);
  const [needsAdminSession, setNeedsAdminSession] = useState(false);
  const [adminKeyInput, setAdminKeyInput] = useState('');

  const closeTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  // Load competitors from API when modal opens if parent didn't pass any, and keep in sync
  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;
    setError(null);

    if (Array.isArray(competitors) && competitors.length > 0) {
      setAvailableCompetitors(competitors);
      return;
    }

    setLoadingCompetitors(true);
    api.getCompetitors()
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.data) ? res.data : [];
        setAvailableCompetitors(list);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.message || 'Failed to load competitors from API.');
      })
      .finally(() => {
        if (!cancelled) setLoadingCompetitors(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, competitors]);

  // Synchronize selected competitorId when availableCompetitors updates
  useEffect(() => {
    if (!Array.isArray(availableCompetitors) || availableCompetitors.length === 0) return;

    setFormData((prev) => {
      const hasValidSelection = availableCompetitors.some((c) => c.id === prev.competitorId);
      if (hasValidSelection) return prev;
      return {
        ...prev,
        competitorId: availableCompetitors[0].id
      };
    });
  }, [availableCompetitors]);

  if (!isOpen) return null;

  const handleClose = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setSuccess(false);
    setError(null);
    setNeedsAdminSession(false);
    setAdminKeyInput('');
    setFormData(createInitialFormState(availableCompetitors[0]?.id || ''));
    onClose();
  };

  const validateForm = () => {
    if (!formData.competitorId) {
      return 'Please select a valid target competitor.';
    }
    if (!formData.title.trim() || formData.title.trim().length < 3) {
      return 'Event title must be at least 3 characters.';
    }
    if (!formData.summary.trim() || formData.summary.trim().length < 5) {
      return 'Event summary must be at least 5 characters.';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(formData.date)) {
      return 'Event date must be in YYYY-MM-DD format.';
    }
    const score = Number(formData.impactScore);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      return 'Impact score must be between 0 and 100.';
    }
    if (formData.sourceUrl.trim() && !isValidHttpUrl(formData.sourceUrl.trim())) {
      return 'Source URL must begin with http:// or https://.';
    }
    return null;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);

    const validationError = validateForm();
    if (validationError) {
      setError(validationError);
      return;
    }

    setLoading(true);
    try {
      if (needsAdminSession && adminKeyInput.trim()) {
        const enteredKey = adminKeyInput.trim();
        setAdminKeyInput('');
        await api.loginAdminSession(enteredKey);
        setNeedsAdminSession(false);
      } else {
        // Ensure any existing HttpOnly cookie session's CSRF token is loaded into memory
        await api.getAuthSession().catch(() => {});
      }

      const payload = {
        competitorId: formData.competitorId,
        title: formData.title.trim(),
        summary: formData.summary.trim(),
        date: formData.date,
        category: formData.category,
        severity: formData.severity,
        impactScore: Number(formData.impactScore),
        strategicShift: formData.strategicShift.trim(),
        tags: formData.tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        sourceUrl: formData.sourceUrl.trim() || null
      };

      const res = await api.createEvent(payload);
      setSuccess(true);
      closeTimerRef.current = setTimeout(() => {
        setSuccess(false);
        onEventAdded && onEventAdded(res.data);
        setFormData(createInitialFormState(availableCompetitors[0]?.id || ''));
        onClose();
      }, 1000);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setNeedsAdminSession(true);
      }
      setError(err.message || 'Failed to index event into memory.');
    } finally {
      setLoading(false);
    }
  };

  const hasCompetitors = availableCompetitors.length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fadeIn">
      <div className="glass-panel border border-slate-700/80 rounded-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-6 relative shadow-2xl">
        {/* Modal Close Button */}
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close modal"
          className="absolute top-4 right-4 text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Modal Header */}
        <div className="flex items-center space-x-3 mb-6">
          <div className="p-2.5 rounded-xl bg-brand-600/20 text-brand-400 border border-brand-500/30">
            <Database className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-white">
              Index Competitor Event
            </h3>
            <p className="text-xs text-slate-400">
              Record a verified competitor move into memory storage.
            </p>
          </div>
        </div>

        {success ? (
          <div className="py-8 text-center space-y-3">
            <CheckCircle className="w-12 h-12 text-emerald-400 mx-auto animate-bounce" />
            <h4 className="text-lg font-bold text-white">Event Indexed Successfully!</h4>
            <p className="text-xs text-slate-400">Timeline and competitor memory updated.</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 text-sm">
            {error && (
              <div className="p-3 rounded-lg bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs">
                {error}
              </div>
            )}

            {!loadingCompetitors && !hasCompetitors ? (
              <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-400 text-center">
                No competitors are available to attach an event to. Verify the backend API is running.
              </div>
            ) : (
              <>
                {/* Select Competitor */}
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Target Competitor *
                  </label>
                  <select
                    required
                    disabled={loadingCompetitors}
                    value={formData.competitorId}
                    onChange={(e) => setFormData({ ...formData, competitorId: e.target.value })}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                  >
                    {loadingCompetitors && <option value="">Loading competitors...</option>}
                    {availableCompetitors.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.category})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Title */}
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Event Title *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={200}
                    placeholder="e.g., Slashed Enterprise tier pricing by 20%"
                    value={formData.title}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                  />
                </div>

                {/* Date, Category & Severity Row */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Event Date *
                    </label>
                    <input
                      type="date"
                      required
                      value={formData.date}
                      onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Category
                    </label>
                    <select
                      value={formData.category}
                      onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                    >
                      {EVENT_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>{cat}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Threat Severity
                    </label>
                    <select
                      value={formData.severity}
                      onChange={(e) => setFormData({ ...formData, severity: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                    >
                      <option value="CRITICAL">CRITICAL</option>
                      <option value="HIGH">HIGH</option>
                      <option value="MEDIUM">MEDIUM</option>
                      <option value="LOW">LOW</option>
                    </select>
                  </div>
                </div>

                {/* Summary */}
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Event Summary *
                  </label>
                  <textarea
                    required
                    minLength={5}
                    rows={3}
                    placeholder="Provide detailed description of what took place..."
                    value={formData.summary}
                    onChange={(e) => setFormData({ ...formData, summary: e.target.value })}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                  />
                </div>

                {/* Source URL & Impact Score */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Source URL (HTTP/HTTPS, Optional)
                    </label>
                    <input
                      type="url"
                      placeholder="https://example.com/announcement"
                      value={formData.sourceUrl}
                      onChange={(e) => setFormData({ ...formData, sourceUrl: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Impact (0–100)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={formData.impactScore}
                      onChange={(e) => setFormData({ ...formData, impactScore: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                    />
                  </div>
                </div>

                {/* Strategic Shift Description */}
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Strategic Shift Impact (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g., Land-grab tactic targeting enterprise migration"
                    value={formData.strategicShift}
                    onChange={(e) => setFormData({ ...formData, strategicShift: e.target.value })}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                  />
                </div>

                {/* Tags */}
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Tags (Comma-separated, Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="API, Release, Strategy"
                    value={formData.tags}
                    onChange={(e) => setFormData({ ...formData, tags: e.target.value })}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-brand-500"
                  />
                </div>

                {/* Server-managed HttpOnly session login prompt (key is never persisted in browser storage) */}
                {needsAdminSession && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-1.5">
                    <label className="flex items-center space-x-1.5 text-xs font-semibold text-amber-300">
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>Admin Session Required (HttpOnly Cookie)</span>
                    </label>
                    <input
                      type="password"
                      autoComplete="off"
                      placeholder="Enter server ADMIN_API_KEY to start session..."
                      value={adminKeyInput}
                      onChange={(e) => setAdminKeyInput(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
                    />
                    <p className="text-[11px] text-slate-400">
                      Exchanged once with the server for an HttpOnly session cookie; never stored in browser storage.
                    </p>
                  </div>
                )}
              </>
            )}

            {/* Submit Button */}
            <div className="pt-3 flex justify-end space-x-3">
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 hover:bg-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading || loadingCompetitors || !hasCompetitors}
                className="flex items-center space-x-1.5 px-5 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-semibold shadow-lg shadow-brand-600/30 disabled:opacity-50"
              >
                {loading ? (
                  <span>Indexing Memory...</span>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Store Event Node</span>
                  </>
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
