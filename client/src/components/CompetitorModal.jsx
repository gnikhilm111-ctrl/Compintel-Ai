import React, { useEffect, useState } from 'react';
import { X, Building2, CheckCircle2, AlertCircle, KeyRound } from 'lucide-react';
import { api } from '../services/api';

function isValidHttpUrl(val) {
  if (!val || typeof val !== 'string') return false;
  try {
    const parsed = new URL(val.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function CompetitorModal({ isOpen, onClose, initialData = null, onSaved }) {
  const isEditing = Boolean(initialData?.id);

  const [name, setName] = useState('');
  const [website, setWebsite] = useState('');
  const [industry, setIndustry] = useState('');
  const [tagline, setTagline] = useState('');
  const [description, setDescription] = useState('');
  const [strategicFocusText, setStrategicFocusText] = useState('');
  const [techStackText, setTechStackText] = useState('');
  const [headquarters, setHeadquarters] = useState('');
  const [threatLevel, setThreatLevel] = useState('MEDIUM');
  const [threatScore, setThreatScore] = useState('50');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [needsAdminSession, setNeedsAdminSession] = useState(false);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(initialData?.name || '');
    setWebsite(initialData?.website || '');
    setIndustry(initialData?.industry || initialData?.category || '');
    setTagline(initialData?.tagline || '');
    setDescription(initialData?.description || '');
    setStrategicFocusText(Array.isArray(initialData?.strategicFocus) ? initialData.strategicFocus.join(', ') : '');
    setTechStackText(Array.isArray(initialData?.techStack) ? initialData.techStack.join(', ') : '');
    setHeadquarters(initialData?.headquarters || '');
    setThreatLevel(initialData?.threatLevel || 'MEDIUM');
    setThreatScore(initialData?.threatScore !== undefined && initialData?.threatScore !== null ? String(initialData.threatScore) : '50');
    setError(null);
    setNeedsAdminSession(false);
    setAdminKeyInput('');
    setSuccess(false);
  }, [isOpen, initialData]);

  if (!isOpen) return null;

  const parseCommaList = (text) =>
    text
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const submitPayload = async () => {
    setError(null);

    if (!name.trim() || name.trim().length < 2) {
      setError('Competitor name must be at least 2 characters.');
      return;
    }

    if (website.trim() && !isValidHttpUrl(website)) {
      setError('Website must be a valid HTTP or HTTPS URL (e.g. https://example.com).');
      return;
    }

    const scoreNum = Number.parseInt(threatScore, 10);
    if (!Number.isFinite(scoreNum) || scoreNum < 0 || scoreNum > 100) {
      setError('Threat score must be a number between 0 and 100.');
      return;
    }

    const payload = {
      name: name.trim(),
      website: website.trim() || null,
      industry: industry.trim() || 'General',
      tagline: tagline.trim() || null,
      description: description.trim(),
      strategicFocus: parseCommaList(strategicFocusText),
      techStack: parseCommaList(techStackText),
      headquarters: headquarters.trim() || null,
      threatLevel,
      threatScore: scoreNum
    };

    setSubmitting(true);
    try {
      await api.getAuthSession().catch(() => {});
      const res = isEditing
        ? await api.updateCompetitor(initialData.id, payload)
        : await api.createCompetitor(payload);

      setSuccess(true);
      setTimeout(() => {
        if (onSaved) onSaved(res.data);
        onClose();
      }, 450);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setNeedsAdminSession(true);
      }
      setError(err.message || `Failed to ${isEditing ? 'update' : 'create'} competitor.`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    await submitPayload();
  };

  const handleUnlockAndRetry = async (e) => {
    e.preventDefault();
    if (!adminKeyInput.trim()) return;
    const key = adminKeyInput.trim();
    setAdminKeyInput('');
    setError(null);
    setSubmitting(true);
    try {
      await api.loginAdminSession(key);
      setNeedsAdminSession(false);
      await submitPayload();
    } catch (err) {
      setError(err.message || 'Failed to authenticate admin session.');
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fadeIn">
      <div className="glass-panel w-full max-w-xl rounded-2xl border border-slate-700/80 shadow-2xl overflow-hidden bg-slate-950 max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-900/50">
          <div className="flex items-center space-x-2">
            <div className="p-2 rounded-lg bg-brand-600/20 text-brand-400 border border-brand-500/30">
              <Building2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white">
                {isEditing ? `Edit ${initialData.name}` : 'Add Tracked Competitor'}
              </h3>
              <p className="text-[11px] text-slate-400">
                Persist real company metadata in PostgreSQL for live research & event tracking
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            type="button"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {needsAdminSession && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs space-y-2">
              <div className="flex items-center space-x-2 text-amber-300 font-semibold">
                <KeyRound className="w-4 h-4 shrink-0" />
                <span>Admin Write Session Required</span>
              </div>
              <p className="text-slate-300 text-[11px]">
                Enter the server admin key to start an HttpOnly authenticated session for competitor management.
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={adminKeyInput}
                  onChange={(e) => setAdminKeyInput(e.target.value)}
                  placeholder="Enter server ADMIN_API_KEY"
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  onClick={handleUnlockAndRetry}
                  disabled={submitting || !adminKeyInput.trim()}
                  className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs disabled:opacity-50"
                >
                  Unlock & Save
                </button>
              </div>
            </div>
          )}

          {success && (
            <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Competitor {isEditing ? 'updated' : 'saved'} in PostgreSQL!</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Company Name *</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Stripe, Vercel, Anthropic"
                required
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Official Website</label>
              <input
                type="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://company.com"
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Industry / Category</label>
              <input
                type="text"
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                placeholder="e.g. Cloud Infrastructure"
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Headquarters</label>
              <input
                type="text"
                value={headquarters}
                onChange={(e) => setHeadquarters(e.target.value)}
                placeholder="e.g. San Francisco, CA"
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">Tagline</label>
            <input
              type="text"
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              placeholder="Concise positioning summary"
              className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">Company Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="Core products, target segment, and competitive context..."
              className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500 resize-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Strategic Focus (comma-separated)</label>
              <input
                type="text"
                value={strategicFocusText}
                onChange={(e) => setStrategicFocusText(e.target.value)}
                placeholder="Enterprise Pricing, AI Agents"
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Tech Stack (comma-separated)</label>
              <input
                type="text"
                value={techStackText}
                onChange={(e) => setTechStackText(e.target.value)}
                placeholder="Kubernetes, Postgres, React"
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Threat Level</label>
              <select
                value={threatLevel}
                onChange={(e) => setThreatLevel(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
              >
                <option value="LOW">LOW</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="HIGH">HIGH</option>
                <option value="CRITICAL">CRITICAL</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">Threat Score (0–100)</label>
              <input
                type="number"
                min="0"
                max="100"
                value={threatScore}
                onChange={(e) => setThreatScore(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-brand-500"
              />
            </div>
          </div>

          <div className="flex items-center justify-end space-x-3 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-medium text-slate-400 hover:text-white bg-slate-900 hover:bg-slate-800 border border-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-brand-600 to-indigo-600 hover:from-brand-500 hover:to-indigo-500 shadow-lg shadow-brand-600/25 disabled:opacity-50"
            >
              {submitting ? 'Saving...' : (isEditing ? 'Save Changes' : 'Add Competitor')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
