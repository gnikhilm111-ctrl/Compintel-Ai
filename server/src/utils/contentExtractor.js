/**
 * CompIntel AI - Content Extractor & URL Normalization Helpers
 */

import { isValidIsoDate } from './validation.js';

const HTML_ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' '
};

function decodeHtmlEntities(text) {
  return text
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (m) => HTML_ENTITIES[m.toLowerCase()] || m)
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return n >= 32 && n <= 126 ? String.fromCharCode(n) : ' ';
    });
}

function normalizeIsoDateMatch(raw) {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (match && isValidIsoDate(match[1])) return match[1];
  const parsed = new Date(raw.trim());
  if (!Number.isNaN(parsed.getTime())) {
    const iso = parsed.toISOString().split('T')[0];
    if (isValidIsoDate(iso)) return iso;
  }
  return null;
}

/**
 * Extracts readable title, publicationDate, robots directive check, and clean text
 * from supported HTTP response content types.
 */
export function extractTextFromResponse({ body = '', contentType = 'text/html' } = {}) {
  const raw = typeof body === 'string' ? body : '';
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();

  if (mime === 'text/plain') {
    return {
      title: null,
      publishedDate: null,
      noindex: false,
      text: raw.replace(/\s+/g, ' ').trim().slice(0, 4000)
    };
  }

  if (mime === 'application/json') {
    try {
      const parsed = JSON.parse(raw);
      const text = JSON.stringify(parsed, null, 2).slice(0, 4000);
      return {
        title: typeof parsed?.title === 'string' ? parsed.title.trim().slice(0, 300) : null,
        publishedDate: normalizeIsoDateMatch(parsed?.publishedDate || parsed?.published_at || parsed?.date || ''),
        noindex: false,
        text
      };
    } catch {
      return {
        title: null,
        publishedDate: null,
        noindex: false,
        text: raw.slice(0, 4000)
      };
    }
  }

  if (mime === 'application/xml' || mime === 'text/xml' || mime === 'application/rss+xml' || mime === 'application/atom+xml') {
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const pubDateMatch = raw.match(/<(?:pubDate|published|updated)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated)>/i);
    const stripped = decodeHtmlEntities(
      raw
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/<[^>]+>/g, ' ')
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 4000);

    return {
      title: titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim().slice(0, 300) : null,
      publishedDate: pubDateMatch ? normalizeIsoDateMatch(pubDateMatch[1]) : null,
      noindex: false,
      text: stripped
    };
  }

  // HTML / XHTML extraction
  const robotsMatch = raw.match(/<meta[^>]+name=["']robots["'][^>]+content=["']([^"']+)["'][^>]*>/i)
    || raw.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']robots["'][^>]*>/i);
  const robotsContent = robotsMatch ? robotsMatch[1].toLowerCase() : '';
  const noindex = robotsContent.includes('noindex') || robotsContent.includes('none');

  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim().slice(0, 300)
    : null;

  const descMetaMatch = raw.match(/<meta[^>]+(?:name=["']description["']|property=["']og:description["'])[^>]+content=["']([^"']+)["']/i)
    || raw.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name=["']description["']|property=["']og:description["'])/i);
  const metaDescription = descMetaMatch
    ? decodeHtmlEntities(descMetaMatch[1]).replace(/\s+/g, ' ').trim().slice(0, 600)
    : '';

  const dateMetaPatterns = [
    /<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']article:published_time["']/i,
    /<meta[^>]+name=["'](?:pubdate|publishdate|date|DC\.date\.issued|datePublished)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+itemprop=["']datePublished["'][^>]+content=["']([^"']+)["']/i,
    /<time[^>]+datetime=["']([^"']+)["']/i
  ];

  let publishedDate = null;
  for (const pat of dateMetaPatterns) {
    const m = raw.match(pat);
    if (m && m[1]) {
      publishedDate = normalizeIsoDateMatch(m[1]);
      if (publishedDate) break;
    }
  }

  const stripHtmlFragment = (fragment) => {
    const cleaned = String(fragment || '')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|nav|footer|aside|iframe|form|header)[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article|br)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');
    return decodeHtmlEntities(cleaned)
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };

  // Prefer primary <article> or <main> content so top-of-page navigation/menus do not
  // exhaust the extraction character budget on large corporate/news HTML documents.
  const mainMatch = raw.match(/<article[^>]*>([\s\S]*?)<\/article\s*>/i)
    || raw.match(/<main[^>]*>([\s\S]*?)<\/main\s*>/i);
  const primaryText = mainMatch ? stripHtmlFragment(mainMatch[1]) : '';
  const fullText = stripHtmlFragment(raw);
  let text = primaryText.length >= 120 ? primaryText : fullText;

  if (!text && metaDescription) {
    text = metaDescription;
  } else if (text.length < 120 && metaDescription && !text.includes(metaDescription)) {
    text = `${metaDescription}\n${text}`.trim();
  }

  return {
    title,
    publishedDate,
    noindex,
    text: text.slice(0, 6000)
  };
}

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid'
]);

/**
 * Normalizes an HTTP/HTTPS URL for duplicate source detection.
 */
export function normalizeUrlForDedupe(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = '';
    for (const key of [...parsed.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.searchParams.sort();
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.protocol.toLowerCase()}//${parsed.hostname.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}
