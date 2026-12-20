/**
 * CompIntel AI - Input & URL Validation Utilities
 */

export const ALLOWED_CATEGORIES = [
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
  'M&A',
  'General'
];

export const ALLOWED_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

/**
 * Validates that a string is a safe HTTP or HTTPS URL (rejects javascript:, data:, file:, etc.)
 */
export function isValidHttpUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validates a YYYY-MM-DD calendar date string without rolling over invalid dates.
 */
export function isValidIsoDate(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;

  const [year, month, day] = trimmed.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    !Number.isNaN(date.getTime()) &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Normalizes a category string against ALLOWED_CATEGORIES (case-insensitive).
 */
export function normalizeCategory(category) {
  if (typeof category !== 'string') return null;
  const trimmed = category.trim();
  return ALLOWED_CATEGORIES.find((c) => c.toLowerCase() === trimmed.toLowerCase()) || null;
}

/**
 * Validates and normalizes incoming POST /api/events payloads.
 */
export function validateEventPayload(payload = {}, validCompetitorIds = null) {
  const errors = [];

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Request body must be a JSON object.'], data: null };
  }

  const competitorId = typeof payload.competitorId === 'string' ? payload.competitorId.trim() : '';
  const title = typeof payload.title === 'string' ? payload.title.trim() : '';
  const summary = typeof payload.summary === 'string'
    ? payload.summary.trim()
    : (typeof payload.description === 'string' ? payload.description.trim() : '');

  if (!competitorId) {
    errors.push('competitorId is required.');
  } else if (!/^[a-z0-9-]+$/i.test(competitorId) || competitorId.length > 64) {
    errors.push('competitorId must be an alphanumeric/hyphen identifier up to 64 characters.');
  } else if (Array.isArray(validCompetitorIds) && !validCompetitorIds.includes(competitorId.toLowerCase())) {
    errors.push(`Unknown competitorId '${competitorId}'.`);
  }

  if (!title || title.length < 3 || title.length > 200) {
    errors.push('title is required and must be between 3 and 200 characters.');
  }

  if (!summary || summary.length < 5 || summary.length > 5000) {
    errors.push('summary is required and must be between 5 and 5000 characters.');
  }

  // Date validation (optional; defaults to today)
  let date = new Date().toISOString().split('T')[0];
  if (payload.date !== undefined && payload.date !== null && String(payload.date).trim() !== '') {
    const rawDate = String(payload.date).trim();
    if (!isValidIsoDate(rawDate)) {
      errors.push('date must be a valid YYYY-MM-DD calendar date.');
    } else {
      date = rawDate;
    }
  }

  // Category validation
  let category = 'General';
  if (payload.category !== undefined && payload.category !== null && String(payload.category).trim() !== '') {
    const normalized = normalizeCategory(String(payload.category));
    if (!normalized) {
      errors.push(`category must be one of: ${ALLOWED_CATEGORIES.join(', ')}.`);
    } else {
      category = normalized;
    }
  }

  // Severity validation
  let severity = 'MEDIUM';
  if (payload.severity !== undefined && payload.severity !== null && String(payload.severity).trim() !== '') {
    const sev = String(payload.severity).trim().toUpperCase();
    if (!ALLOWED_SEVERITIES.includes(sev)) {
      errors.push(`severity must be one of: ${ALLOWED_SEVERITIES.join(', ')}.`);
    } else {
      severity = sev;
    }
  }

  // Impact Score validation
  let impactScore = 75;
  if (payload.impactScore !== undefined && payload.impactScore !== null && payload.impactScore !== '') {
    const num = Number(payload.impactScore);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      errors.push('impactScore must be a number between 0 and 100.');
    } else {
      impactScore = Math.round(num);
    }
  }

  // Source URL validation (reject javascript:, data:, etc.)
  let sourceUrl = null;
  const rawSource = payload.sourceUrl ?? payload.source;
  if (rawSource !== undefined && rawSource !== null && String(rawSource).trim() !== '') {
    const trimmedUrl = String(rawSource).trim();
    if (!isValidHttpUrl(trimmedUrl)) {
      errors.push('sourceUrl must be a valid http:// or https:// URL.');
    } else {
      sourceUrl = trimmedUrl;
    }
  }

  // Strategic shift validation
  let strategicShift = '';
  if (payload.strategicShift !== undefined && payload.strategicShift !== null) {
    if (typeof payload.strategicShift !== 'string' || payload.strategicShift.trim().length > 500) {
      errors.push('strategicShift must be a string up to 500 characters.');
    } else {
      strategicShift = payload.strategicShift.trim();
    }
  }

  // Tags validation
  let tags = [];
  if (Array.isArray(payload.tags)) {
    tags = payload.tags
      .map((t) => (typeof t === 'string' ? t.trim() : ''))
      .filter((t) => t.length > 0 && t.length <= 40)
      .slice(0, 20);
  } else if (typeof payload.tags === 'string') {
    tags = payload.tags
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && t.length <= 40)
      .slice(0, 20);
  }

  if (errors.length > 0) {
    return { valid: false, errors, data: null };
  }

  return {
    valid: true,
    errors: [],
    data: {
      competitorId: competitorId.toLowerCase(),
      competitorName: typeof payload.competitorName === 'string' ? payload.competitorName.trim() : undefined,
      title,
      summary,
      category,
      severity,
      impactScore,
      date,
      strategicShift,
      tags,
      sourceUrl
    }
  };
}

/**
 * Validates and normalizes competitor create/update payloads.
 */
export function validateCompetitorPayload(payload = {}, { isUpdate = false } = {}) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Request body must be a JSON object.'], data: null };
  }

  const out = {};

  if (!isUpdate || payload.name !== undefined) {
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    if (!name || name.length < 2 || name.length > 120) {
      errors.push('name is required and must be between 2 and 120 characters.');
    } else {
      out.name = name;
    }
  }

  if (payload.website !== undefined) {
    if (payload.website === null || String(payload.website).trim() === '') {
      out.website = null;
    } else {
      const w = String(payload.website).trim();
      if (!isValidHttpUrl(w)) {
        errors.push('website must be a valid http:// or https:// URL.');
      } else {
        out.website = w;
      }
    }
  }

  const rawIndustry = payload.industry ?? payload.category;
  if (!isUpdate || rawIndustry !== undefined) {
    const ind = typeof rawIndustry === 'string' ? rawIndustry.trim() : '';
    if (!ind && !isUpdate) {
      out.industry = 'General';
    } else if (ind.length > 100) {
      errors.push('industry/category must be at most 100 characters.');
    } else if (ind) {
      out.industry = ind;
    }
  }

  if (payload.description !== undefined) {
    if (typeof payload.description !== 'string' || payload.description.trim().length > 2500) {
      errors.push('description must be a string up to 2500 characters.');
    } else {
      out.description = payload.description.trim();
    }
  } else if (!isUpdate) {
    out.description = '';
  }

  if (payload.tagline !== undefined) {
    if (payload.tagline === null || String(payload.tagline).trim() === '') {
      out.tagline = null;
    } else if (typeof payload.tagline !== 'string' || payload.tagline.trim().length > 240) {
      errors.push('tagline must be a string up to 240 characters.');
    } else {
      out.tagline = payload.tagline.trim();
    }
  }

  const normalizeStrList = (val, fieldName) => {
    if (val === undefined) return undefined;
    if (Array.isArray(val)) {
      return val
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter((item) => item.length > 0 && item.length <= 120)
        .slice(0, 25);
    }
    if (typeof val === 'string') {
      return val
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item.length <= 120)
        .slice(0, 25);
    }
    errors.push(`${fieldName} must be an array of strings or comma-separated string.`);
    return undefined;
  };

  const focusList = normalizeStrList(payload.strategicFocus, 'strategicFocus');
  if (focusList !== undefined) out.strategicFocus = focusList;

  const techList = normalizeStrList(payload.techStack, 'techStack');
  if (techList !== undefined) out.techStack = techList;

  for (const optionalField of ['headquarters', 'employees', 'funding', 'founded', 'marketShare']) {
    if (payload[optionalField] !== undefined) {
      if (payload[optionalField] === null || String(payload[optionalField]).trim() === '') {
        out[optionalField] = null;
      } else if (String(payload[optionalField]).trim().length > 100) {
        errors.push(`${optionalField} must be at most 100 characters.`);
      } else {
        out[optionalField] = String(payload[optionalField]).trim();
      }
    }
  }

  if (payload.threatLevel !== undefined) {
    const lvl = String(payload.threatLevel).trim().toUpperCase();
    if (!ALLOWED_SEVERITIES.includes(lvl)) {
      errors.push(`threatLevel must be one of: ${ALLOWED_SEVERITIES.join(', ')}.`);
    } else {
      out.threatLevel = lvl;
    }
  }

  if (payload.threatScore !== undefined && payload.threatScore !== null && payload.threatScore !== '') {
    const score = Number(payload.threatScore);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      errors.push('threatScore must be a number between 0 and 100.');
    } else {
      out.threatScore = Math.round(score);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, data: null };
  }

  return { valid: true, errors: [], data: out };
}

/**
 * Strips control characters and neutralizes delimiter injection markers
 * when passing untrusted web or user content into LLM prompts.
 */
export function sanitizeUntrustedText(text, maxLength = 2000) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/<\/?untrusted_[^>]*>/gi, '[redacted-tag]')
    .slice(0, maxLength)
    .trim();
}

/**
 * Inspects eventDate vs publicationDate against explicit historical origin years
 * mentioned in event text (e.g. "Launched in May 2002" on a 2026 blog article).
 * Prevents retrospective article publication dates from masquerading as recent events.
 */
export function assessFindingDateProvenance({
  eventDate = null,
  publicationDate = null,
  title = '',
  description = '',
  evidenceExcerpt = ''
} = {}) {
  const normEventDate = isValidIsoDate(String(eventDate || '')) ? String(eventDate).trim().slice(0, 10) : null;
  const normPubDate = isValidIsoDate(String(publicationDate || '')) ? String(publicationDate).trim().slice(0, 10) : null;
  const text = `${title || ''} ${description || ''} ${evidenceExcerpt || ''}`;

  const yearMatches = [];
  const pattern = /\b(?:in|since|from|launched(?:\s+in)?|started(?:\s+in)?|founded(?:\s+in)?|established(?:\s+in)?|introduced(?:\s+in)?|created(?:\s+in)?|began(?:\s+in)?|originated(?:\s+in)?)\s+(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+)?((?:19|20)\d{2})\b/gi;
  let m;
  while ((m = pattern.exec(text)) !== null) {
    const yr = Number(m[1]);
    if (Number.isFinite(yr) && !yearMatches.includes(yr)) {
      yearMatches.push(yr);
    }
  }

  const eventYear = normEventDate ? Number(normEventDate.slice(0, 4)) : null;
  const pubYear = normPubDate ? Number(normPubDate.slice(0, 4)) : null;
  const matchesPubDate = Boolean(normEventDate && normPubDate && normEventDate === normPubDate);
  const olderTextYears = eventYear
    ? yearMatches.filter((yr) => yr <= eventYear - 2)
    : [];

  const hasDateDiscrepancy = Boolean(
    normEventDate &&
    olderTextYears.length > 0 &&
    (matchesPubDate || !normPubDate || pubYear === eventYear)
  );

  const discrepancyReason = hasDateDiscrepancy
    ? `Stored eventDate (${normEventDate}) ${matchesPubDate ? 'matches source publicationDate' : 'conflicts with historical text'} while source text cites ${olderTextYears.join(', ')}; treat ${normEventDate} as source/article date, not the original event date.`
    : null;

  const effectiveDateType = hasDateDiscrepancy
    ? 'publication_date_discrepancy'
    : (normEventDate ? 'event_date' : (normPubDate ? 'publication_date' : 'unspecified'));

  return {
    eventDate: normEventDate,
    publicationDate: normPubDate,
    effectiveEventDate: hasDateDiscrepancy ? null : normEventDate,
    effectiveDateType,
    hasDateDiscrepancy,
    referencedHistoricalYears: olderTextYears,
    discrepancyReason
  };
}
