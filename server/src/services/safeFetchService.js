/**
 * CompIntel AI - Centralized SSRF-Safe External Fetch Service
 *
 * Enforces:
 * - HTTP/HTTPS protocol allowlist only (no file:, javascript:, data:, ftp:, etc.)
 * - Rejects embedded credentials (`user:pass@`), malformed URLs, and non-80/443 ports
 * - Blocks localhost, internal hostnames (.local, .internal, single-label),
 *   loopback, private IPv4/IPv6, CGNAT, link-local, cloud metadata (169.254.169.254),
 *   and IPv4-mapped / NAT64 IPv6 addresses
 * - Resolves DNS prior to connection and pins the validated IP on socket connect
 *   (defeating DNS rebinding while keeping TLS SNI hostname verification)
 * - Manual redirect handling with full revalidation on every hop
 * - Strict connect/response/total timeouts, MIME allowlist, and streaming byte caps
 */

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export const DEFAULT_MAX_BYTES = 1_000_000; // 1 MB
export const DEFAULT_MAX_REDIRECTS = 3;
export const DEFAULT_CONNECT_TIMEOUT_MS = 4_000;
export const DEFAULT_TOTAL_TIMEOUT_MS = 10_000;

export const ALLOWED_CONTENT_TYPES = [
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'application/xml',
  'text/xml',
  'application/rss+xml',
  'application/atom+xml',
  'application/json'
];

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'instance-data',
  '169.254.169.254',
  '100.100.100.200'
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.arpa',
  '.lan',
  '.home',
  '.corp',
  '.intranet'
];

/**
 * Parses an IPv4 dotted-quad string into an unsigned 32-bit integer, or null if invalid.
 */
function parseIpv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    result = ((result << 8) | num) >>> 0;
  }
  return result;
}

function intToIpv4(num) {
  return [
    (num >>> 24) & 0xff,
    (num >>> 16) & 0xff,
    (num >>> 8) & 0xff,
    num & 0xff
  ].join('.');
}

function isIpv4InCidr(ipInt, baseStr, prefixLen) {
  const baseInt = parseIpv4ToInt(baseStr);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

/**
 * Checks whether an IPv4 address belongs to loopback, private, CGNAT, link-local,
 * multicast, documentation, or reserved ranges.
 */
export function isBlockedIpv4(ip) {
  const ipInt = parseIpv4ToInt(ip);
  if (ipInt === null) return true;

  const blockedCidrs = [
    ['0.0.0.0', 8],       // "This" network
    ['10.0.0.0', 8],      // RFC 1918 Private
    ['100.64.0.0', 10],   // RFC 6598 Shared / CGNAT
    ['127.0.0.0', 8],     // Loopback
    ['169.254.0.0', 16],  // Link-local & Cloud Metadata (169.254.169.254)
    ['172.16.0.0', 12],   // RFC 1918 Private
    ['192.0.0.0', 24],    // IETF Protocol Assignments
    ['192.0.2.0', 24],    // TEST-NET-1
    ['192.88.99.0', 24],  // 6to4 Relay Anycast
    ['192.168.0.0', 16],  // RFC 1918 Private
    ['198.18.0.0', 15],   // Network Benchmarking
    ['198.51.100.0', 24], // TEST-NET-2
    ['203.0.113.0', 24],  // TEST-NET-3
    ['224.0.0.0', 4],     // Multicast
    ['240.0.0.0', 4]      // Reserved / Broadcast
  ];

  return blockedCidrs.some(([base, prefix]) => isIpv4InCidr(ipInt, base, prefix));
}

/**
 * Expands an IPv6 address (including embedded IPv4 tail and `::` compression) into 8 16-bit hextets.
 */
function parseIpv6ToHextets(rawIp) {
  const zoneIdx = rawIp.indexOf('%');
  const ip = (zoneIdx >= 0 ? rawIp.slice(0, zoneIdx) : rawIp).toLowerCase();

  if (net.isIPv6(ip) === false) return null;

  // Normalize embedded IPv4 tail if present (e.g. ::ffff:127.0.0.1)
  let working = ip;
  const lastColon = working.lastIndexOf(':');
  const tail = lastColon >= 0 ? working.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const v4Int = parseIpv4ToInt(tail);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const sides = working.split('::');
  if (sides.length > 2) return null;

  const left = sides[0] ? sides[0].split(':').filter(Boolean) : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);

  if (sides.length === 1 && missing !== 0) return null;
  if (sides.length === 2 && missing < 1) return null;

  const fullParts = [
    ...left,
    ...Array(Math.max(0, missing)).fill('0'),
    ...right
  ];

  if (fullParts.length !== 8) return null;

  const hextets = fullParts.map((h) => Number.parseInt(h, 16));
  if (hextets.some((n) => !Number.isFinite(n) || n < 0 || n > 0xffff)) {
    return null;
  }
  return hextets;
}

/**
 * Checks whether an IPv6 address is unspecified, loopback, unique-local (fc00::/7),
 * link-local (fe80::/10), multicast, documentation, or embeds a blocked IPv4 address.
 */
export function isBlockedIpv6(ip) {
  const hextets = parseIpv6ToHextets(ip);
  if (!hextets) return true;

  const isZeroPrefix = hextets.slice(0, 7).every((h) => h === 0);

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (isZeroPrefix && (hextets[7] === 0 || hextets[7] === 1)) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff
  ) {
    const v4Int = ((hextets[6] << 16) | hextets[7]) >>> 0;
    return isBlockedIpv4(intToIpv4(v4Int));
  }

  // ::/96 (IPv4-compatible IPv6 deprecated)
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0
  ) {
    const v4Int = ((hextets[6] << 16) | hextets[7]) >>> 0;
    return isBlockedIpv4(intToIpv4(v4Int));
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (
    hextets[0] === 0x0064 &&
    hextets[1] === 0xff9b &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0
  ) {
    const v4Int = ((hextets[6] << 16) | hextets[7]) >>> 0;
    return isBlockedIpv4(intToIpv4(v4Int));
  }

  // 100::/64 (Discard-Only)
  if (hextets[0] === 0x0100 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0) {
    return true;
  }

  // 2001:db8::/32 (Documentation)
  if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) {
    return true;
  }

  // fc00::/7 (Unique Local Addresses - private IPv6)
  if ((hextets[0] & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10 (Link-local) and fec0::/10 (deprecated site-local)
  if ((hextets[0] & 0xffc0) === 0xfe80 || (hextets[0] & 0xffc0) === 0xfec0) {
    return true;
  }

  // ff00::/8 (Multicast)
  if ((hextets[0] & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

/**
 * Checks whether an IP address (v4 or v6) is prohibited for outbound fetches.
 */
export function isBlockedIp(rawIp) {
  if (typeof rawIp !== 'string' || !rawIp.trim()) return true;
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  const ipVersion = net.isIP(cleaned);
  if (ipVersion === 4) return isBlockedIpv4(cleaned);
  if (ipVersion === 6) return isBlockedIpv6(cleaned);
  return true;
}

/**
 * Validates URL syntax, protocol, port, credentials, and hostname rules
 * BEFORE performing DNS resolution.
 */
export function validateExternalUrlSyntax(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { valid: false, error: 'URL must be a string.' };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { valid: false, error: 'URL is empty or exceeds maximum length.' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Malformed external URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Only HTTP and HTTPS protocols are permitted.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'URLs containing embedded credentials are not permitted.' };
  }

  // Restrict to standard web ports only
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    return { valid: false, error: 'Non-standard network ports are blocked by SSRF policy.' };
  }
  if (parsed.protocol === 'http:' && parsed.port === '443') {
    return { valid: false, error: 'Mismatched protocol and port.' };
  }
  if (parsed.protocol === 'https:' && parsed.port === '80') {
    return { valid: false, error: 'Mismatched protocol and port.' };
  }

  const hostname = parsed.hostname.replace(/\.+$/, '').toLowerCase();
  if (!hostname) {
    return { valid: false, error: 'URL hostname is missing.' };
  }

  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return { valid: false, error: 'Target hostname is blocked by SSRF policy.' };
  }

  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return { valid: false, error: 'Internal/local domain suffix is blocked by SSRF policy.' };
  }

  const rawIpCandidate = hostname.replace(/^\[|\]$/g, '');
  const ipKind = net.isIP(rawIpCandidate);
  if (ipKind !== 0) {
    if (isBlockedIp(rawIpCandidate)) {
      return { valid: false, error: 'Target IP address is blocked by SSRF policy.' };
    }
  } else {
    // Reject single-label hostnames (e.g., http://redis, http://metadata) and numeric/octal IP tricks
    if (!hostname.includes('.')) {
      return { valid: false, error: 'Single-label internal hostnames are blocked by SSRF policy.' };
    }
    if (/^\d+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
      return { valid: false, error: 'Obfuscated numeric hostnames are blocked by SSRF policy.' };
    }
  }

  return { valid: true, url: parsed, hostname };
}

/**
 * Resolves DNS records for `hostname`, verifies EVERY returned IP against `isBlockedIp`,
 * and returns a pinned IP address to prevent DNS rebinding.
 */
async function resolveAndValidateHost(hostname, dnsLookupFn) {
  const bareHost = hostname.replace(/^\[|\]$/g, '');
  const literalIpKind = net.isIP(bareHost);
  if (literalIpKind !== 0) {
    if (isBlockedIp(bareHost)) {
      throw createSafeFetchError('Target IP address is blocked by SSRF policy.', 'SSRF_BLOCKED', 403);
    }
    return { address: bareHost, family: literalIpKind };
  }

  let records;
  try {
    records = await dnsLookupFn(bareHost, { all: true, verbatim: true });
  } catch {
    throw createSafeFetchError('Unable to resolve external hostname.', 'DNS_RESOLUTION_FAILED', 502);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw createSafeFetchError('External hostname did not resolve to any address.', 'DNS_NO_RECORDS', 502);
  }

  for (const record of records) {
    if (!record?.address || isBlockedIp(record.address)) {
      throw createSafeFetchError(
        'Resolved network address is blocked by SSRF policy.',
        'SSRF_DNS_BLOCKED',
        403
      );
    }
  }

  return {
    address: records[0].address,
    family: records[0].family || net.isIP(records[0].address)
  };
}

function createSafeFetchError(message, code, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function isSupportedContentType(contentTypeHeader = '') {
  const normalized = String(contentTypeHeader).split(';')[0].trim().toLowerCase();
  if (!normalized) return false;
  return ALLOWED_CONTENT_TYPES.includes(normalized);
}

/**
 * Executes a single HTTP/HTTPS request pinned to a pre-validated IP address.
 */
function executePinnedHttpRequest({
  urlObj,
  pinnedIp,
  method = 'GET',
  headers = {},
  body = null,
  connectTimeoutMs,
  totalTimeoutMs,
  maxBytes,
  allowedContentTypes = ALLOWED_CONTENT_TYPES,
  requestImpl,
  signal = null
}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(createSafeFetchError('External request cancelled.', 'ABORT_ERR', 499));
    }

    const isHttps = urlObj.protocol === 'https:';
    const transport = requestImpl || (isHttps ? https.request : http.request);
    let settled = false;
    let totalTimer = null;
    let connectTimer = null;
    let req = null;

    const cleanupListeners = () => {
      if (signal && onSignalAbort) {
        signal.removeEventListener('abort', onSignalAbort);
      }
    };

    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (totalTimer) clearTimeout(totalTimer);
      if (connectTimer) clearTimeout(connectTimer);
      if (req && !req.destroyed) req.destroy();
      reject(err);
    };

    const finishResolve = (val) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (totalTimer) clearTimeout(totalTimer);
      if (connectTimer) clearTimeout(connectTimer);
      resolve(val);
    };

    const onSignalAbort = () => {
      finishReject(createSafeFetchError('External request aborted.', 'ABORT_ERR', 499));
    };
    if (signal) {
      signal.addEventListener('abort', onSignalAbort, { once: true });
    }

    totalTimer = setTimeout(() => {
      finishReject(createSafeFetchError('External request exceeded total timeout.', 'REQUEST_TIMEOUT', 504));
    }, totalTimeoutMs);

    const requestOptions = {
      protocol: urlObj.protocol,
      hostname: urlObj.hostname.replace(/^\[|\]$/g, ''),
      port: urlObj.port || (isHttps ? 443 : 80),
      path: `${urlObj.pathname}${urlObj.search}`,
      method,
      headers: {
        'User-Agent': 'CompIntel-AI-Research/2.0 (+https://localhost)',
        Accept: allowedContentTypes.join(', '),
        ...headers
      },
      // Pin the pre-validated IP at socket connection time to defeat DNS rebinding
      lookup: (_host, lookupOpts, cb) => {
        if (typeof lookupOpts === 'function') {
          return lookupOpts(null, pinnedIp.address, pinnedIp.family);
        }
        if (lookupOpts && lookupOpts.all) {
          return cb(null, [{ address: pinnedIp.address, family: pinnedIp.family }]);
        }
        return cb(null, pinnedIp.address, pinnedIp.family);
      },
      ...(isHttps ? { servername: urlObj.hostname.replace(/^\[|\]$/g, ''), rejectUnauthorized: true } : {})
    };

    try {
      req = transport(requestOptions, (res) => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }

        const statusCode = res.statusCode || 0;

        // Handle redirects manually (caller revalidates Location target)
        if ([301, 302, 303, 307, 308].includes(statusCode)) {
          res.resume();
          return finishResolve({
            isRedirect: true,
            statusCode,
            location: res.headers.location || ''
          });
        }

        const contentType = res.headers['content-type'] || '';
        if (statusCode >= 200 && statusCode < 300) {
          const mime = String(contentType).split(';')[0].trim().toLowerCase();
          if (!allowedContentTypes.includes(mime)) {
            res.resume();
            return finishReject(
              createSafeFetchError(
                `Unsupported response content type '${mime || 'unknown'}'.`,
                'UNSUPPORTED_CONTENT_TYPE',
                415
              )
            );
          }
        }

        const contentLengthHeader = res.headers['content-length'];
        if (contentLengthHeader !== undefined) {
          const declaredLen = Number.parseInt(String(contentLengthHeader), 10);
          if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
            res.resume();
            return finishReject(
              createSafeFetchError('External response exceeded maximum allowed size.', 'RESPONSE_TOO_LARGE', 413)
            );
          }
        }

        const chunks = [];
        let totalBytes = 0;

        res.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > maxBytes) {
            res.destroy();
            return finishReject(
              createSafeFetchError('External response exceeded maximum allowed size.', 'RESPONSE_TOO_LARGE', 413)
            );
          }
          chunks.push(buf);
        });

        res.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          finishResolve({
            isRedirect: false,
            statusCode,
            headers: res.headers,
            contentType: String(contentType).split(';')[0].trim().toLowerCase(),
            body: rawBody,
            byteLength: totalBytes
          });
        });

        res.on('error', () => {
          finishReject(createSafeFetchError('Failed while reading external response.', 'RESPONSE_READ_ERROR', 502));
        });
      });

      connectTimer = setTimeout(() => {
        finishReject(createSafeFetchError('Connection to external host timed out.', 'CONNECT_TIMEOUT', 504));
      }, connectTimeoutMs);

      req.on('socket', (socket) => {
        socket.once('connect', () => {
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
        });
      });

      req.on('error', () => {
        finishReject(createSafeFetchError('External network request failed.', 'NETWORK_ERROR', 502));
      });

      if (body !== null && body !== undefined) {
        req.write(typeof body === 'string' ? body : JSON.stringify(body));
      }
      req.end();
    } catch {
      finishReject(createSafeFetchError('Failed to initialize external request.', 'REQUEST_INIT_ERROR', 500));
    }
  });
}

/**
 * Centralized SSRF-safe external fetch gateway.
 * Never leaks internal network details in errors.
 */
export async function safeFetchExternalUrl(rawUrl, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = null,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    maxBytes = DEFAULT_MAX_BYTES,
    connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
    totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
    allowedContentTypes = ALLOWED_CONTENT_TYPES,
    dnsLookup = dns.lookup,
    requestImpl = null,
    signal = null
  } = options;

  let currentUrl = rawUrl;
  let currentMethod = method;
  let currentBody = body;
  const deadlineAt = Date.now() + totalTimeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (signal?.aborted) {
      throw createSafeFetchError('External request aborted.', 'ABORT_ERR', 499);
    }

    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      throw createSafeFetchError('External request exceeded total timeout.', 'REQUEST_TIMEOUT', 504);
    }

    const syntax = validateExternalUrlSyntax(currentUrl);
    if (!syntax.valid) {
      throw createSafeFetchError(syntax.error, 'INVALID_OR_BLOCKED_URL', 400);
    }

    const pinnedIp = await resolveAndValidateHost(syntax.hostname, dnsLookup);

    const result = await executePinnedHttpRequest({
      urlObj: syntax.url,
      pinnedIp,
      method: currentMethod,
      headers,
      body: currentBody,
      connectTimeoutMs: Math.min(connectTimeoutMs, remainingMs),
      totalTimeoutMs: remainingMs,
      maxBytes,
      allowedContentTypes,
      requestImpl,
      signal
    });

    if (!result.isRedirect) {
      return {
        finalUrl: syntax.url.toString(),
        statusCode: result.statusCode,
        headers: result.headers,
        contentType: result.contentType,
        body: result.body,
        byteLength: result.byteLength,
        redirectsFollowed: hop
      };
    }

    if (hop >= maxRedirects) {
      throw createSafeFetchError('Too many redirects.', 'TOO_MANY_REDIRECTS', 502);
    }

    if (!result.location) {
      throw createSafeFetchError('Redirect response missing Location header.', 'INVALID_REDIRECT', 502);
    }

    let nextUrl;
    try {
      nextUrl = new URL(result.location, syntax.url).toString();
    } catch {
      throw createSafeFetchError('Redirect Location header is malformed.', 'INVALID_REDIRECT', 502);
    }

    // Revalidate nextUrl on next loop iteration before resolving/connecting
    currentUrl = nextUrl;
    if (result.statusCode === 301 || result.statusCode === 302 || result.statusCode === 303) {
      currentMethod = 'GET';
      currentBody = null;
    }
  }

  throw createSafeFetchError('Too many redirects.', 'TOO_MANY_REDIRECTS', 502);
}

export { isSupportedContentType };
