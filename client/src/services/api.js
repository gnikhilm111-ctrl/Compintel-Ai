/**
 * CompIntel AI - Frontend API Service Client
 *
 * Uses server-managed HttpOnly cookie sessions + in-memory per-session CSRF token.
 * Never reads or stores ADMIN_API_KEY in Vite env vars, localStorage, or sessionStorage.
 */

function resolveApiBase() {
  const raw = (import.meta.env?.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return '/api';
  if (raw.endsWith('/api')) return raw;
  return `${raw}/api`;
}

const API_BASE = resolveApiBase();
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const LONG_RUNNING_TIMEOUT_MS = 75_000;

// In-memory CSRF token issued by the server for the active HttpOnly session (never an admin secret)
let inMemoryCsrfToken = '';

export function isValidHttpUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getTimeoutForRequest(url, options = {}) {
  if (Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0) {
    return Number(options.timeoutMs);
  }
  if (
    url.includes('/research') ||
    url.includes('/intelligence/analyze') ||
    url.includes('/intelligence/gap-analysis') ||
    url.includes('/chat') ||
    url.includes('/analysis/')
  ) {
    return LONG_RUNNING_TIMEOUT_MS;
  }
  return DEFAULT_REQUEST_TIMEOUT_MS;
}

async function fetchJSON(url, options = {}) {
  const controller = new AbortController();
  const externalSignal = options.signal;
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timeoutMs = getTimeoutForRequest(url, options);
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const method = String(options.method || 'GET').toUpperCase();
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers
    };

    if (method !== 'GET' && method !== 'HEAD' && inMemoryCsrfToken && !headers['x-csrf-token']) {
      headers['x-csrf-token'] = inMemoryCsrfToken;
    }

    const { timeoutMs: _ignoredTimeout, signal: _ignoredSignal, ...fetchOpts } = options;

    const res = await fetch(url, {
      ...fetchOpts,
      signal: controller.signal,
      credentials: API_BASE.startsWith('http') ? 'include' : 'same-origin',
      headers
    });

    const rawText = await res.text();
    let data = null;
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }
    }

    if (res.status === 401) {
      inMemoryCsrfToken = '';
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('compintel:session-expired'));
      }
    }

    if (!res.ok) {
      const error = new Error(
        data?.error || data?.message || `HTTP error ${res.status}${res.statusText ? ` (${res.statusText})` : ''}`
      );
      error.status = res.status;
      error.details = data?.errors;
      error.requestId = data?.requestId || res.headers.get('x-request-id') || null;
      throw error;
    }

    return data ?? {};
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s.`);
      timeoutErr.name = 'TimeoutError';
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    if (err?.name !== 'AbortError') {
      console.error(`API Error on ${url}:`, err);
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function emitSessionChanged(authenticated) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('compintel:session-changed', { detail: { authenticated } }));
  }
}

function emitCompetitorsChanged() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('compintel:competitors-changed'));
  }
}

export const api = {
  // GET /api/auth/session
  getAuthSession: async () => {
    const res = await fetchJSON(`${API_BASE}/auth/session`);
    inMemoryCsrfToken = typeof res?.csrfToken === 'string' ? res.csrfToken : '';
    emitSessionChanged(Boolean(res?.authenticated));
    return res;
  },

  // POST /api/auth/session (exchanges credential once for HttpOnly session cookie + CSRF token)
  loginAdminSession: async (apiKey) => {
    const res = await fetchJSON(`${API_BASE}/auth/session`, {
      method: 'POST',
      body: JSON.stringify({ apiKey })
    });
    inMemoryCsrfToken = typeof res?.csrfToken === 'string' ? res.csrfToken : '';
    emitSessionChanged(Boolean(res?.authenticated));
    return res;
  },

  // POST /api/auth/logout
  logoutAdminSession: async () => {
    const res = await fetchJSON(`${API_BASE}/auth/logout`, {
      method: 'POST'
    });
    inMemoryCsrfToken = '';
    emitSessionChanged(false);
    return res;
  },

  // GET /api/competitors
  getCompetitors: async () => {
    return fetchJSON(`${API_BASE}/competitors`);
  },

  // POST /api/competitors
  createCompetitor: async (competitorData) => {
    const res = await fetchJSON(`${API_BASE}/competitors`, {
      method: 'POST',
      body: JSON.stringify(competitorData)
    });
    emitCompetitorsChanged();
    return res;
  },

  // PUT /api/competitors/:id
  updateCompetitor: async (id, competitorData) => {
    const res = await fetchJSON(`${API_BASE}/competitors/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(competitorData)
    });
    emitCompetitorsChanged();
    return res;
  },

  // DELETE /api/competitors/:id
  deleteCompetitor: async (id) => {
    const res = await fetchJSON(`${API_BASE}/competitors/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
    emitCompetitorsChanged();
    return res;
  },

  // GET /api/competitors/:id/research-runs
  getCompetitorResearchRuns: async (id) => {
    return fetchJSON(`${API_BASE}/competitors/${encodeURIComponent(id)}/research-runs`);
  },

  // GET /api/competitors/:id
  getCompetitorById: async (id) => {
    return fetchJSON(`${API_BASE}/competitors/${encodeURIComponent(id)}`);
  },

  // GET /api/competitors/:id/events
  getCompetitorEvents: async (id) => {
    return fetchJSON(`${API_BASE}/competitors/${encodeURIComponent(id)}/events`);
  },

  // POST /api/competitors/:id/research (Live Competitor Research Workflow)
  runLiveResearch: async (competitorId, topic = '') => {
    return fetchJSON(`${API_BASE}/competitors/${encodeURIComponent(competitorId)}/research`, {
      method: 'POST',
      body: JSON.stringify({ topic })
    });
  },

  // GET /api/events
  getEvents: async (filters = {}, fetchOptions = {}) => {
    const params = new URLSearchParams();
    if (filters.query) params.append('query', filters.query);
    if (filters.competitorId) params.append('competitorId', filters.competitorId);
    if (filters.category) params.append('category', filters.category);
    if (filters.limit) params.append('limit', filters.limit);

    const queryString = params.toString();
    return fetchJSON(`${API_BASE}/events${queryString ? `?${queryString}` : ''}`, fetchOptions);
  },

  // POST /api/events
  createEvent: async (eventData) => {
    return fetchJSON(`${API_BASE}/events`, {
      method: 'POST',
      body: JSON.stringify(eventData)
    });
  },

  // POST /api/chat
  sendChatMessage: async ({ message, competitorId, history, category }) => {
    return fetchJSON(`${API_BASE}/chat`, {
      method: 'POST',
      body: JSON.stringify({ message, competitorId, history, category })
    });
  },

  // GET /api/stats
  getDashboardStats: async () => {
    return fetchJSON(`${API_BASE}/stats`);
  },

  // POST /api/analysis/strategy
  getStrategyAnalysis: async ({ query, competitorId }) => {
    return fetchJSON(`${API_BASE}/analysis/strategy`, {
      method: 'POST',
      body: JSON.stringify({ query, competitorId })
    });
  },

  // POST /api/intelligence/analyze (Multi-Agent Intelligence Workflow)
  runMultiAgentAnalysis: async ({ competitorId, analysisObjective, analysisScope = 'full', forceFreshResearch = false }) => {
    return fetchJSON(`${API_BASE}/intelligence/analyze`, {
      method: 'POST',
      body: JSON.stringify({ competitorId, analysisObjective, analysisScope, forceFreshResearch })
    });
  },

  // GET /api/intelligence/competitors/:id/runs
  getCompetitorAnalysisRuns: async (competitorId) => {
    return fetchJSON(`${API_BASE}/intelligence/competitors/${encodeURIComponent(competitorId)}/runs`);
  },

  // GET /api/intelligence/runs/:runId
  getAnalysisRunById: async (runId) => {
    return fetchJSON(`${API_BASE}/intelligence/runs/${encodeURIComponent(runId)}`);
  },

  // GET /api/intelligence/dashboard
  getIntelligenceDashboard: async () => {
    return fetchJSON(`${API_BASE}/intelligence/dashboard`);
  },

  // GET /api/intelligence/competitors/:id/overview
  getCompetitorStrategicOverview: async (competitorId) => {
    return fetchJSON(`${API_BASE}/intelligence/competitors/${encodeURIComponent(competitorId)}/overview`);
  },

  // POST /api/intelligence/gap-analysis
  runGapAnalysis: async ({ subjectCompetitorId, comparedCompetitorIds = [] }) => {
    return fetchJSON(`${API_BASE}/intelligence/gap-analysis`, {
      method: 'POST',
      body: JSON.stringify({ subjectCompetitorId, comparedCompetitorIds })
    });
  },

  // GET /api/intelligence/alerts
  listAlerts: async ({ competitorId, status, limit } = {}) => {
    const params = new URLSearchParams();
    if (competitorId) params.append('competitorId', competitorId);
    if (status) params.append('status', status);
    if (limit) params.append('limit', limit);
    const qs = params.toString();
    return fetchJSON(`${API_BASE}/intelligence/alerts${qs ? `?${qs}` : ''}`);
  },

  // PATCH /api/intelligence/alerts/:alertId
  updateAlertStatus: async (alertId, status, statusNote = null) => {
    return fetchJSON(`${API_BASE}/intelligence/alerts/${encodeURIComponent(alertId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, ...(statusNote ? { statusNote } : {}) })
    });
  },

  // GET /api/health
  getHealthStatus: async () => {
    return fetchJSON(`${API_BASE}/health`);
  }
};
