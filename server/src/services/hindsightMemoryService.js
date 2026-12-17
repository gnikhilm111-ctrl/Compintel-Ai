/**
 * CompIntel AI - Hindsight Long-Term Memory Service (Cloud Integration)
 * 
 * Connected to REAL Hindsight Cloud API via official @vectorize-io/hindsight-client.
 * Primary storage: Hindsight Cloud Vector Memory Bank (HINDSIGHT_BANK_ID).
 * 
 * Uses:
 * - retain() to store competitor events into Hindsight Cloud
 * - recall() / listMemories() to retrieve competitor memories from Hindsight Cloud
 * - Sanitizes all metadata values to string primitives expected by Hindsight Cloud API schema.
 */

import dotenv from 'dotenv';
dotenv.config();

import { HindsightClient } from '@vectorize-io/hindsight-client';
import { logger } from '../utils/logger.js';
import { isValidHttpUrl, isValidIsoDate } from '../utils/validation.js';

let cachedClient = null;
let cachedClientKey = '';
const localSessionStore = [];
const HINDSIGHT_HEALTH_TIMEOUT_MS = 5000;

function getHindsightTimeoutMs() {
  const n = Number.parseInt(String(process.env.HINDSIGHT_TIMEOUT_MS || ''), 10);
  if (!Number.isFinite(n)) return 8000;
  return Math.min(Math.max(n, 500), 30_000);
}

async function withHindsightTimeout(promise, timeoutMs = getHindsightTimeoutMs(), label = 'Hindsight request') {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`${label} timed out after ${timeoutMs}ms.`);
          err.code = 'HINDSIGHT_TIMEOUT';
          reject(err);
        }, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sanitizeHindsightError(err) {
  return String(err?.message || 'Hindsight connection failed.')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    .replace(/\b(hsk_[A-Za-z0-9_-]{8,})\b/gi, '[REDACTED_KEY]')
    .slice(0, 300);
}

const PLACEHOLDER_HINDSIGHT_KEYS = new Set([
  '',
  'your_hindsight_api_key_here',
  'PASTE_YOUR_HINDSIGHT_KEY_HERE'
]);

/**
 * Checks whether a non-placeholder HINDSIGHT_API_KEY is configured.
 */
export function isHindsightConfigured() {
  const apiKey = (process.env.HINDSIGHT_API_KEY || '').trim();
  return Boolean(apiKey && !PLACEHOLDER_HINDSIGHT_KEYS.has(apiKey));
}

/**
 * Clears ephemeral local session memory (primarily for automated tests).
 */
export function clearLocalMemoryStore() {
  localSessionStore.length = 0;
}

function toSafeIsoTimestamp(dateStr) {
  if (isValidIsoDate(dateStr)) {
    return new Date(`${dateStr}T00:00:00.000Z`).toISOString();
  }
  const parsed = new Date(dateStr);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString();
  }
  return new Date().toISOString();
}

/**
 * Returns instantiated HindsightClient ensuring process.env is fully populated
 */
export function getHindsightClient() {
  const apiKey = (process.env.HINDSIGHT_API_KEY || '').trim();
  const baseUrl = (process.env.HINDSIGHT_BASE_URL || 'https://api.hindsight.vectorize.io').trim();
  const cacheKey = `${apiKey}|${baseUrl}`;

  if (!cachedClient || cachedClientKey !== cacheKey) {
    logger.info(`Initializing Hindsight Cloud Client (BaseURL: "${baseUrl}", Key configured: ${isHindsightConfigured()})`);
    cachedClient = new HindsightClient({
      apiKey,
      baseUrl
    });
    cachedClientKey = cacheKey;
  }

  return cachedClient;
}

export const hindsightClient = new Proxy({}, {
  get(target, prop) {
    const client = getHindsightClient();
    const value = client[prop];
    return typeof value === 'function' ? value.bind(client) : value;
  }
});

function getBankId() {
  return process.env.HINDSIGHT_BANK_ID || 'compintel-memory';
}

/**
 * Helper to ensure EVERY metadata value is a string primitive
 * as required by Hindsight Cloud API schema (Record<string, string>)
 */
function sanitizeMetadata(meta = {}) {
  const sanitized = {};
  for (const [key, value] of Object.entries(meta)) {
    if (value === null || value === undefined) {
      sanitized[key] = '';
    } else if (Array.isArray(value)) {
      sanitized[key] = value.join(', ');
    } else if (typeof value === 'object') {
      sanitized[key] = JSON.stringify(value);
    } else {
      sanitized[key] = String(value);
    }
  }
  return sanitized;
}

/**
 * Text normalization for semantic deduplication
 */
function normalizeText(text) {
  if (!text) return '';
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Computes Jaccard word similarity between two texts
 */
function computeJaccardSimilarity(textA, textB) {
  const normA = normalizeText(textA);
  const normB = normalizeText(textB);
  
  if (!normA || !normB) return 0;
  if (normA === normB) return 1.0;
  
  const wordsA = new Set(normA.split(' ').filter(w => w.length >= 3));
  const wordsB = new Set(normB.split(' ').filter(w => w.length >= 3));
  
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  
  let intersectionCount = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) {
      intersectionCount++;
    }
  }
  
  const unionSize = wordsA.size + wordsB.size - intersectionCount;
  return unionSize > 0 ? (intersectionCount / unionSize) : 0;
}

const SIGNATURE_TOPICS = [
  { name: 'FedRAMP Compliance', terms: ['fedramp', 'federal cloud compliance'] },
  { name: 'CISO Hire', terms: ['elena vance', 'chief information security officer', 'ciso'] },
  { name: 'Sales Model / Trial Keys', terms: ['trial keys', 'proof-of-concept', 'poc deployment', 'self-serve trial'] },
  { name: 'Enterprise Rebrand', terms: ['mission-critical enterprise data infrastructure', 'rebranded tagline', 'rebrand'] },
  { name: 'SAML SSO', terms: ['saml 2.0', 'saml sso', 'okta'] },
  { name: 'Private VPC', terms: ['private cloud vpc', 'govcloud', 'single-tenant vpc'] }
];

function shareSignatureTopic(textA, textB) {
  const normA = normalizeText(textA);
  const normB = normalizeText(textB);
  
  for (const topic of SIGNATURE_TOPICS) {
    const matchA = topic.terms.some(t => normA.includes(t));
    const matchB = topic.terms.some(t => normB.includes(t));
    if (matchA && matchB) {
      return true;
    }
  }
  return false;
}

/**
 * Determines whether two memory nodes represent the exact same underlying event
 */
function areMemoriesDuplicate(memA, memB) {
  if (memA.id && memB.id && memA.id === memB.id && !memA.id.startsWith('recalled-')) {
    return true;
  }
  
  if (memA.competitorId && memB.competitorId && memA.competitorId.toLowerCase() !== memB.competitorId.toLowerCase()) {
    return false;
  }

  const combinedA = `${memA.title} ${memA.summary}`;
  const combinedB = `${memB.title} ${memB.summary}`;

  if (shareSignatureTopic(combinedA, combinedB)) {
    return true;
  }

  const jaccard = computeJaccardSimilarity(combinedA, combinedB);
  return jaccard >= 0.40;
}

function evidenceRank(mem) {
  if (mem?.evidenceQuality === 'full_page') return 2;
  if (mem?.evidenceQuality === 'snippet_only') return 1;
  return 1;
}

/**
 * Selects the canonical memory from two duplicate memories, never overwriting stronger evidence with weaker evidence.
 */
function pickCanonicalMemory(memA, memB) {
  const rankA = evidenceRank(memA);
  const rankB = evidenceRank(memB);
  if (rankA !== rankB) {
    return rankA > rankB ? memA : memB;
  }

  const isEvtA = memA.id && memA.id.startsWith('evt-');
  const isEvtB = memB.id && memB.id.startsWith('evt-');
  
  if (isEvtA && !isEvtB) return memA;
  if (isEvtB && !isEvtA) return memB;
  
  if (isEvtA && isEvtB) {
    if (memA.id.length < memB.id.length) return memA;
    if (memB.id.length < memA.id.length) return memB;
  }

  if (memA.date !== memB.date) {
    const timeA = new Date(memA.date).getTime();
    const timeB = new Date(memB.date).getTime();
    if (!Number.isNaN(timeA) && !Number.isNaN(timeB)) {
      return timeA < timeB ? memA : memB;
    }
  }

  const scoreA = memA.relevanceScore ?? memA.hindsightVectorSimilarity ?? 0;
  const scoreB = memB.relevanceScore ?? memB.hindsightVectorSimilarity ?? 0;
  if (scoreA !== scoreB) {
    return scoreA > scoreB ? memA : memB;
  }

  const lenA = (memA.summary || '').length;
  const lenB = (memB.summary || '').length;
  return lenA >= lenB ? memA : memB;
}

/**
 * Deduplicates array of memories and preserves canonical events
 */
export function deduplicateSemanticMemories(memories = []) {
  if (!Array.isArray(memories) || memories.length <= 1) return memories;

  const result = [];
  const removedDuplicates = [];

  for (const item of memories) {
    let duplicateIndex = -1;
    for (let i = 0; i < result.length; i++) {
      if (areMemoriesDuplicate(item, result[i])) {
        duplicateIndex = i;
        break;
      }
    }

    if (duplicateIndex >= 0) {
      const existing = result[duplicateIndex];
      const canonical = pickCanonicalMemory(existing, item);
      const discarded = canonical === existing ? item : existing;
      
      removedDuplicates.push({
        discardedId: discarded.id,
        discardedTitle: discarded.title,
        keptId: canonical.id,
        keptTitle: canonical.title
      });

      result[duplicateIndex] = canonical;
    } else {
      result.push(item);
    }
  }

  if (removedDuplicates.length > 0) {
    logger.info(`[Semantic Deduplication] Removed ${removedDuplicates.length} duplicate memory node(s):`, removedDuplicates);
  }

  return result;
}

// Production startup must never automatically seed fabricated competitor intelligence.
// Explicit development seeding lives in server/prisma/seed.js.

/**
 * Health check performing a real Hindsight API operation
 */
export async function getHindsightHealth() {
  const bankId = getBankId();
  const baseUrl = (process.env.HINDSIGHT_BASE_URL || 'https://api.hindsight.vectorize.io').trim();

  if (!isHindsightConfigured()) {
    return {
      status: 'unconfigured',
      mode: 'local-session',
      bankId,
      baseUrl,
      message: 'HINDSIGHT_API_KEY is not configured; using ephemeral local session store.',
      timestamp: new Date().toISOString()
    };
  }

  const client = getHindsightClient();

  try {
    let timer;
    const config = await Promise.race([
      client.getBankConfig(bankId),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Hindsight health check timed out.')), HINDSIGHT_HEALTH_TIMEOUT_MS);
      })
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    return {
      status: 'connected',
      mode: 'hindsight-cloud',
      bankId,
      baseUrl,
      config,
      timestamp: new Date().toISOString()
    };
  } catch (err) {
    const safeError = sanitizeHindsightError(err);
    logger.error(`Hindsight Health Check failed for bank '${bankId}':`, { error: safeError });
    return {
      status: 'error',
      mode: 'hindsight-cloud',
      bankId,
      baseUrl,
      error: process.env.NODE_ENV === 'production' ? 'Hindsight service unreachable or authentication failed.' : safeError,
      timestamp: new Date().toISOString()
    };
  }
}

class HindsightMemoryService {
  /**
   * Insert a new competitor event into long-term Hindsight Cloud Memory using retain(),
   * or into the ephemeral local session store when Hindsight Cloud is unconfigured.
   */
  async storeEvent(eventData) {
    const eventId = eventData.id || `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const competitorId = (eventData.competitorId || (eventData.competitor ? eventData.competitor.toLowerCase().replace(/\s+/g, '-') : 'general')).toLowerCase();
    const competitorName = eventData.competitorName || eventData.competitor || competitorId;
    const title = eventData.title || 'Untitled Event';
    const summary = eventData.summary || eventData.description || '';
    const category = eventData.category || 'General';
    const severity = eventData.severity || 'MEDIUM';
    const impactScore = Number.isFinite(Number(eventData.impactScore)) ? Number(eventData.impactScore) : 75;
    const date = isValidIsoDate(eventData.date)
      ? eventData.date
      : (isValidIsoDate(eventData.eventDate)
          ? eventData.eventDate
          : (isValidIsoDate(eventData.publicationDate) ? eventData.publicationDate : null));
    const eventDate = isValidIsoDate(eventData.eventDate) ? eventData.eventDate : null;
    const publicationDate = isValidIsoDate(eventData.publicationDate) ? eventData.publicationDate : null;
    const strategicShift = eventData.strategicShift || eventData.strategicImplications || '';
    const strategicImplications = eventData.strategicImplications || strategicShift || '';
    const sourceTitle = typeof eventData.sourceTitle === 'string' ? eventData.sourceTitle.trim() : null;
    const evidenceExcerpt = typeof eventData.evidenceExcerpt === 'string' ? eventData.evidenceExcerpt.trim() : null;
    const evidenceQuality = eventData.evidenceQuality || null;
    const extractionStatus = eventData.extractionStatus || null;
    const tagsArr = Array.isArray(eventData.tags) ? eventData.tags : [category, competitorId];
    const rawSource = eventData.sourceUrl || eventData.source || '';
    const sourceUrl = isValidHttpUrl(rawSource) ? rawSource.trim() : null;

    const normalizedEvent = {
      id: eventId,
      competitorId,
      competitorName,
      competitor: competitorName,
      title,
      summary,
      description: summary,
      category,
      severity,
      impactScore,
      date,
      eventDate,
      publicationDate,
      strategicShift,
      strategicImplications,
      tags: tagsArr,
      sourceUrl,
      source: sourceUrl,
      sourceTitle,
      evidenceExcerpt,
      evidenceQuality,
      extractionStatus,
      hindsightVectorSimilarity: null,
      aiAnalysisNote: eventData.aiAnalysisNote || null
    };

    if (!isHindsightConfigured()) {
      logger.warn('[Hindsight] HINDSIGHT_API_KEY not configured. Storing event in ephemeral local session memory.');
      const entry = {
        ...normalizedEvent,
        storageMode: 'local-session'
      };
      // If replacing an existing weaker event by ID, upgrade in place; otherwise prepend
      const existingIdx = eventData.id ? localSessionStore.findIndex((e) => e.id === eventData.id) : -1;
      if (existingIdx >= 0) {
        localSessionStore[existingIdx] = entry;
      } else {
        localSessionStore.unshift(entry);
      }
      return entry;
    }

    const bankId = getBankId();
    const client = getHindsightClient();

    const retainContent = `[COMPETITOR EVENT]
Date: ${date || 'Unspecified'}
Competitor: ${competitorName} (${competitorId})
Title: ${title}
Category: ${category}
Severity: ${severity} | Impact Score: ${impactScore}/100
Summary: ${summary}${strategicImplications ? `\nStrategic Implications: ${strategicImplications}` : ''}${evidenceExcerpt ? `\nEvidence Excerpt: ${evidenceExcerpt}` : ''}${sourceUrl ? `\nSource: ${sourceUrl}` : ''}`;

    // Sanitize metadata so every value is strictly a string primitive
    const metadata = sanitizeMetadata({
      eventId,
      competitorId,
      competitorName,
      title,
      summary,
      category,
      severity,
      impactScore: String(impactScore),
      date: date || '',
      eventDate: eventDate || '',
      publicationDate: publicationDate || '',
      strategicShift,
      strategicImplications,
      sourceUrl: sourceUrl || '',
      sourceTitle: sourceTitle || '',
      evidenceExcerpt: evidenceExcerpt || '',
      evidenceQuality: evidenceQuality || '',
      extractionStatus: extractionStatus || '',
      tags: tagsArr.join(', ')
    });

    logger.info(`[Hindsight Cloud] Executing retain() for event: "${title}" into bank "${bankId}"`);

    const retainResult = await withHindsightTimeout(
      client.retain(bankId, retainContent, {
        timestamp: toSafeIsoTimestamp(date),
        metadata,
        tags: [competitorId, category.toLowerCase(), severity.toLowerCase()]
      }),
      getHindsightTimeoutMs(),
      'Hindsight retain()'
    );

    logger.info(`[Hindsight Cloud] Event retained successfully into bank "${bankId}".`);

    return {
      ...normalizedEvent,
      storageMode: 'hindsight-cloud',
      aiAnalysisNote: eventData.aiAnalysisNote || 'Retained in Hindsight Cloud Vector Store',
      retainResult
    };
  }

  /**
   * Synchronize a canonical PostgreSQL event into Hindsight Cloud when configured.
   * Non-blocking helper: returns null if Hindsight is unconfigured.
   */
  async syncEventToHindsight(eventData) {
    if (!isHindsightConfigured()) return null;
    const retained = await this.storeEvent(eventData);
    return {
      id: retained?.retainResult?.id || retained?.id || eventData.id,
      synced: true
    };
  }

  /**
   * Retrieve memory nodes from Hindsight Cloud Memory using recall(),
   * or filter ephemeral local session store when Hindsight Cloud is unconfigured.
   */
  async queryMemory({ query = '', competitorId = null, category = null, limit = 20 } = {}) {
    const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), 200) : 20;

    if (!isHindsightConfigured()) {
      let results = [...localSessionStore];

      if (competitorId) {
        const compLower = competitorId.toLowerCase();
        results = results.filter(
          (e) => e.competitorId?.toLowerCase() === compLower || e.competitorName?.toLowerCase() === compLower
        );
      }

      if (category) {
        const catLower = category.toLowerCase();
        results = results.filter((e) => e.category?.toLowerCase() === catLower);
      }

      if (query && query.trim()) {
        const qLower = query.trim().toLowerCase();
        const tokens = qLower.split(/\s+/).filter((t) => t.length >= 2);
        results = results.filter((e) => {
          const haystack = `${e.title || ''} ${e.summary || ''} ${e.category || ''} ${e.competitorName || ''} ${(e.tags || []).join(' ')}`.toLowerCase();
          return haystack.includes(qLower) || (tokens.length > 0 && tokens.some((t) => haystack.includes(t)));
        });
      }

      results.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      return results.slice(0, safeLimit);
    }

    const bankId = getBankId();
    const client = getHindsightClient();

    const searchQuery = query || (competitorId ? `competitor ${competitorId}` : 'competitor events pricing strategy product');

    const recallOptions = {
      budget: 'mid'
    };

    if (competitorId) {
      recallOptions.tags = [competitorId.toLowerCase()];
    }

    logger.info(`[Hindsight Cloud] Executing recall() for query="${searchQuery}", competitorId="${competitorId}", bank="${bankId}", options=${JSON.stringify(recallOptions)}`);

    try {
      const recallResponse = await withHindsightTimeout(
        client.recall(bankId, searchQuery, recallOptions),
        getHindsightTimeoutMs(),
        'Hindsight recall()'
      );

      logger.info(`[Hindsight Cloud] recallResponse received for bank "${bankId}". Keys: ${Object.keys(recallResponse || {}).join(', ')}`);

      const recallItemsRaw = recallResponse?.results || recallResponse?.memories || recallResponse?.data || [];
      const recallItems = Array.isArray(recallItemsRaw) ? recallItemsRaw : [];
      logger.info(`[Hindsight Cloud] recall() returned ${recallItems.length} raw memory node(s).`);

      let results = recallItems.map((mem, idx) => {
        const meta = mem.metadata || {};
        const textContent = mem.text || mem.content || '';
        const tagsStr = meta.tags || '';
        const parsedTags = typeof tagsStr === 'string'
          ? tagsStr.split(', ').map((t) => t.trim()).filter(Boolean)
          : (Array.isArray(tagsStr) ? tagsStr : []);

        const rawScore = mem.scores?.final ?? mem.scores?.semantic ?? mem.score ?? null;
        const scoreVal = typeof rawScore === 'number' && Number.isFinite(rawScore)
          ? Number(rawScore.toFixed(2))
          : null;

        const rawSource = meta.sourceUrl || meta.source || '';
        const safeSource = isValidHttpUrl(rawSource) ? rawSource : null;

        return {
          id: meta.eventId || mem.id || `recalled-${idx}`,
          competitorId: meta.competitorId || competitorId || 'unknown',
          competitorName: meta.competitorName || meta.competitorId || 'Competitor',
          competitor: meta.competitorName || meta.competitorId || 'Competitor',
          title: meta.title || textContent.slice(0, 60) || 'Recalled Memory Event',
          summary: meta.summary || textContent || '',
          description: meta.summary || textContent || '',
          category: meta.category || 'General',
          severity: meta.severity || 'MEDIUM',
          impactScore: Number.isFinite(Number(meta.impactScore)) ? Number(meta.impactScore) : null,
          date: isValidIsoDate(meta.date) ? meta.date : null,
          eventDate: isValidIsoDate(meta.eventDate) ? meta.eventDate : null,
          publicationDate: isValidIsoDate(meta.publicationDate) ? meta.publicationDate : null,
          strategicShift: meta.strategicShift || '',
          strategicImplications: meta.strategicImplications || meta.strategicShift || '',
          tags: parsedTags,
          sourceUrl: safeSource,
          source: safeSource,
          sourceTitle: meta.sourceTitle || null,
          evidenceExcerpt: meta.evidenceExcerpt || null,
          evidenceQuality: meta.evidenceQuality || null,
          extractionStatus: meta.extractionStatus || null,
          storageMode: 'hindsight-cloud',
          relevanceScore: scoreVal,
          hindsightVectorSimilarity: scoreVal
        };
      });

      if (category) {
        results = results.filter((e) => e.category.toLowerCase() === category.toLowerCase());
      }

      if (query && query.trim()) {
        const qLower = query.trim().toLowerCase();
        const textFiltered = results.filter((e) => {
          const haystack = `${e.title || ''} ${e.summary || ''} ${e.category || ''} ${e.competitorName || ''} ${(e.tags || []).join(' ')}`.toLowerCase();
          return haystack.includes(qLower);
        });
        if (textFiltered.length > 0) {
          results = textFiltered;
        }
      }

      // Perform semantic deduplication and select canonical events
      const deduplicatedResults = deduplicateSemanticMemories(results);

      logger.info(`[Hindsight Cloud] Returning ${deduplicatedResults.length} deduplicated canonical memory event(s) from ${results.length} raw recall item(s) (limit: ${safeLimit}).`);
      return deduplicatedResults.slice(0, safeLimit);
    } catch (err) {
      logger.error(`[Hindsight Cloud] recall() failed on bank "${bankId}":`, err);
      throw err;
    }
  }

  /**
   * Diagnostic method for safe Hindsight Cloud memory inspection
   */
  async debugMemory(testQuery = 'NovaStack enterprise FedRAMP security') {
    const bankId = getBankId();

    if (!isHindsightConfigured()) {
      return {
        bankId,
        mode: 'local-session',
        testQuery,
        listMemoriesCount: localSessionStore.length,
        memories: localSessionStore.slice(0, 20).map((m) => ({
          id: m.id,
          title: m.title,
          competitorId: m.competitorId
        })),
        recallResultCount: 0,
        recalledSample: []
      };
    }

    const client = getHindsightClient();

    try {
      const listRes = await withHindsightTimeout(
        client.listMemories(bankId, { limit: 20 }),
        getHindsightTimeoutMs(),
        'Hindsight listMemories()'
      );
      const rawMemories = listRes?.data || [];
      const memorySummaries = rawMemories.map(m => ({
        id: m.id,
        title: m.metadata?.title || m.content?.slice(0, 60) || 'Untitled',
        competitorId: m.metadata?.competitorId || 'unknown'
      }));

      const recallOptions = { budget: 'mid' };
      const recallRaw = await withHindsightTimeout(
        client.recall(bankId, testQuery, recallOptions),
        getHindsightTimeoutMs(),
        'Hindsight recall()'
      );
      const recallItems = recallRaw?.results || recallRaw?.memories || recallRaw?.data || [];

      logger.info(`[Hindsight Debug] Bank: ${bankId}`);
      logger.info(`[Hindsight Debug] listMemories count: ${rawMemories.length}`);
      logger.info(`[Hindsight Debug] recall query: "${testQuery}"`);
      logger.info(`[Hindsight Debug] recall response keys: ${Object.keys(recallRaw || {}).join(', ')}`);
      logger.info(`[Hindsight Debug] recall results count: ${recallItems.length}`);

      return {
        bankId,
        testQuery,
        listMemoriesCount: rawMemories.length,
        memories: memorySummaries,
        recallResponseKeys: Object.keys(recallRaw || {}),
        recallResultCount: recallItems.length,
        recalledSample: recallItems.slice(0, 3).map(r => ({
          id: r.id,
          text: (r.text || r.content || '').slice(0, 100),
          metadata: r.metadata
        }))
      };
    } catch (err) {
      logger.error(`[Hindsight Debug] Error in debugMemory:`, err);
      return {
        bankId,
        error: err.message
      };
    }
  }

  /**
   * Get all memory events for a specific competitor from Hindsight Cloud
   */
  async getCompetitorMemory(competitorId) {
    return this.queryMemory({ competitorId, limit: 50 });
  }

  /**
   * Generate Hindsight strategic trajectory profile from Cloud Memory
   */
  async getStrategicTrajectory(competitorId) {
    const events = await this.getCompetitorMemory(competitorId);
    if (!Array.isArray(events) || !events.length) {
      return {
        totalMemoryNodes: 0,
        averageImpact: 0,
        primaryStrategicPillar: null,
        topCategories: [],
        recentVelocity: 'No intelligence data available yet',
        memoryTimeline: []
      };
    }

    const categories = {};
    let totalImpact = 0;
    let impactCount = 0;
    events.forEach((e) => {
      categories[e.category] = (categories[e.category] || 0) + 1;
      if (typeof e.impactScore === 'number' && Number.isFinite(e.impactScore)) {
        totalImpact += e.impactScore;
        impactCount += 1;
      }
    });

    const sortedCategories = Object.entries(categories)
      .sort((a, b) => b[1] - a[1])
      .map(([cat, count]) => ({ category: cat, count }));

    return {
      totalMemoryNodes: events.length,
      averageImpact: impactCount > 0 ? Math.round(totalImpact / impactCount) : 0,
      primaryStrategicPillar: sortedCategories[0]?.category || null,
      topCategories: sortedCategories,
      recentVelocity: events.length > 3 ? 'High Activity' : 'Moderate',
      memoryTimeline: events
    };
  }

  /**
   * List all stored memories from Hindsight Cloud (or ephemeral local store if unconfigured)
   */
  async getAllEvents() {
    if (!isHindsightConfigured()) {
      return [...localSessionStore].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }

    const bankId = getBankId();
    const client = getHindsightClient();

    try {
      const memories = await withHindsightTimeout(
        client.listMemories(bankId, { limit: 100 }),
        getHindsightTimeoutMs(),
        'Hindsight listMemories()'
      );
      if (memories && Array.isArray(memories.data)) {
        const mapped = memories.data.map((m) => {
          const meta = m.metadata || {};
          const tagsStr = meta.tags || '';
          const parsedTags = typeof tagsStr === 'string'
            ? tagsStr.split(', ').map((t) => t.trim()).filter(Boolean)
            : (Array.isArray(tagsStr) ? tagsStr : []);

          const rawSource = meta.sourceUrl || meta.source || '';
          const safeSource = isValidHttpUrl(rawSource) ? rawSource : null;

          return {
            id: meta.eventId || m.id,
            competitorId: meta.competitorId || 'general',
            competitorName: meta.competitorName || meta.competitor || 'Competitor',
            competitor: meta.competitorName || meta.competitor || 'Competitor',
            title: meta.title || m.content?.slice(0, 60) || 'Memory Node',
            summary: meta.summary || m.content || '',
            description: meta.summary || m.content || '',
            category: meta.category || 'General',
            severity: meta.severity || 'MEDIUM',
            impactScore: Number.isFinite(Number(meta.impactScore)) ? Number(meta.impactScore) : null,
            date: isValidIsoDate(meta.date) ? meta.date : null,
            eventDate: isValidIsoDate(meta.eventDate) ? meta.eventDate : null,
            publicationDate: isValidIsoDate(meta.publicationDate) ? meta.publicationDate : null,
            strategicShift: meta.strategicShift || '',
            strategicImplications: meta.strategicImplications || meta.strategicShift || '',
            tags: parsedTags,
            sourceUrl: safeSource,
            source: safeSource,
            sourceTitle: meta.sourceTitle || null,
            evidenceExcerpt: meta.evidenceExcerpt || null,
            evidenceQuality: meta.evidenceQuality || null,
            extractionStatus: meta.extractionStatus || null,
            storageMode: 'hindsight-cloud'
          };
        });
        return deduplicateSemanticMemories(mapped);
      }
      return [];
    } catch (err) {
      logger.error(`[Hindsight Cloud] listMemories() failed on bank "${bankId}":`, err);
      throw err;
    }
  }
}

export const hindsightMemoryService = new HindsightMemoryService();
export default hindsightMemoryService;
