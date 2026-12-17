import React from 'react';

const QUALITY_META = {
  full_page: {
    label: 'Full Page Verified',
    cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
  },
  manual: {
    label: 'Manual w/ Source',
    cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30'
  },
  snippet_only: {
    label: 'Snippet Only',
    cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30'
  },
  unverified: {
    label: 'Unverified',
    cls: 'bg-slate-800 text-slate-300 border-slate-700'
  }
};

export function EvidenceQualityBadge({ quality, className = '' }) {
  const key = quality && QUALITY_META[quality] ? quality : 'unverified';
  const meta = QUALITY_META[key];
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-semibold ${meta.cls} ${className}`}>
      {meta.label}
    </span>
  );
}

export function SeverityBadge({ severity }) {
  const upper = String(severity || 'MEDIUM').toUpperCase();
  const cls =
    upper === 'CRITICAL'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : upper === 'HIGH'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : upper === 'MEDIUM'
          ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
          : 'bg-slate-800 text-slate-300 border-slate-700';

  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${cls}`}>
      {upper}
    </span>
  );
}
