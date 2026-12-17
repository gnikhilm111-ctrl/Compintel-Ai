import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  isBlockedIp,
  isBlockedIpv4,
  isBlockedIpv6,
  safeFetchExternalUrl,
  validateExternalUrlSyntax
} from '../src/services/safeFetchService.js';

/**
 * Creates a mock Node `http.request` / `https.request` implementation without touching real sockets.
 */
function createMockRequestImpl(handler) {
  const calls = [];
  const requestImpl = (options, onResponse) => {
    calls.push(options);
    const req = new EventEmitter();
    req.destroyed = false;
    req.written = [];
    req.write = (chunk) => req.written.push(chunk);
    req.destroy = () => {
      req.destroyed = true;
    };
    req.end = () => {
      queueMicrotask(async () => {
        if (req.destroyed) return;
        // Verify lookup pinning behavior
        let resolvedIp = null;
        if (typeof options.lookup === 'function') {
          await new Promise((resolve) => {
            options.lookup(options.hostname, {}, (_err, addr) => {
              resolvedIp = addr;
              resolve();
            });
          });
        }

        const spec = await handler(options, resolvedIp);
        if (spec?.delayMs) {
          await new Promise((r) => setTimeout(r, spec.delayMs));
          if (req.destroyed) return;
        }
        if (spec?.emitError) {
          req.emit('error', new Error(spec.emitError));
          return;
        }

        const res = new EventEmitter();
        res.statusCode = spec.statusCode ?? 200;
        res.headers = spec.headers ?? { 'content-type': 'text/html; charset=utf-8' };
        res.resume = () => {};
        res.destroy = () => {
          req.destroyed = true;
        };

        onResponse(res);

        if (Array.isArray(spec.chunks)) {
          for (const ch of spec.chunks) {
            if (req.destroyed) break;
            res.emit('data', Buffer.from(ch));
          }
        } else if (spec.body !== undefined) {
          res.emit('data', Buffer.from(spec.body));
        }

        if (!req.destroyed) {
          res.emit('end');
        }
      });
    };
    return req;
  };
  requestImpl.calls = calls;
  return requestImpl;
}

describe('SSRF-Safe External Fetch Service', () => {
  it('blocks localhost, loopback, private IPv4, link-local, metadata, and reserved ranges', () => {
    const blockedHosts = [
      'http://localhost/admin',
      'http://LOCALHOST./status',
      'https://sub.localhost/api',
      'http://127.0.0.1/secret',
      'http://127.0.1.1/secret',
      'http://10.0.0.5/internal',
      'http://172.16.0.1/metrics',
      'http://192.168.1.10/router',
      'http://100.64.0.1/cgnat',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://0.0.0.0/',
      'http://redis.internal/keys',
      'http://printer.local/',
      'http://intranet/admin',
      'http://2130706433/', // Decimal 127.0.0.1 trick
      'ftp://example.com/file',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://user:pass@example.com/secret',
      'https://example.com:8443/custom-port',
      'http://example.com:22/'
    ];

    for (const url of blockedHosts) {
      const check = validateExternalUrlSyntax(url);
      assert.equal(check.valid, false, `Expected '${url}' to be rejected`);
    }

    assert.equal(isBlockedIpv4('93.184.216.34'), false);
    assert.equal(isBlockedIpv4('169.254.169.254'), true);
    assert.equal(isBlockedIpv4('172.31.255.254'), true);
    assert.equal(isBlockedIpv4('172.32.0.1'), false);
  });

  it('blocks IPv6 loopback, ULA, link-local, and IPv4-mapped metadata/loopback addresses', () => {
    const blockedV6 = [
      '::',
      '::1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.1',
      '::ffff:192.168.1.1',
      '64:ff9b::169.254.169.254'
    ];

    for (const ip of blockedV6) {
      assert.equal(isBlockedIpv6(ip), true, `Expected IPv6 '${ip}' to be blocked`);
      assert.equal(isBlockedIp(ip), true, `Expected IP '${ip}' to be blocked`);
    }

    assert.equal(isBlockedIpv6('2606:2800:220:1:248:1893:25c8:1946'), false);
    assert.equal(isBlockedIpv6('::ffff:93.184.216.34'), false);
  });

  it('rejects public hostnames whose DNS resolves to a private IP or mixed public and blocked IP addresses', async () => {
    let requestInvoked = false;
    const mockReq = createMockRequestImpl(() => {
      requestInvoked = true;
      return { statusCode: 200, body: 'ok' };
    });

    // Single private IP returned for public hostname
    await assert.rejects(
      () => safeFetchExternalUrl('https://internal-alias.example.com/admin', {
        dnsLookup: async () => [{ address: '10.20.30.40', family: 4 }],
        requestImpl: mockReq
      }),
      (err) => err.code === 'SSRF_DNS_BLOCKED' && err.statusCode === 403
    );

    // Mixed public + metadata IP returned
    await assert.rejects(
      () => safeFetchExternalUrl('https://rebind.example.com/news', {
        dnsLookup: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 }
        ],
        requestImpl: mockReq
      }),
      (err) => err.code === 'SSRF_DNS_BLOCKED' && err.statusCode === 403
    );

    assert.equal(requestInvoked, false, 'Socket request must not fire when any DNS record is private');
  });

  it('pins the validated DNS IP at connection time to prevent DNS rebinding', async () => {
    let lookupCount = 0;
    const pinnedIpsObserved = [];
    const mockReq = createMockRequestImpl((_opts, pinnedIp) => {
      pinnedIpsObserved.push(pinnedIp);
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: '<html><body><p>Public press release</p></body></html>'
      };
    });

    const result = await safeFetchExternalUrl('https://news.example.com/article', {
      dnsLookup: async () => {
        lookupCount += 1;
        // If a second unpinned lookup ever occurred, it would return 127.0.0.1
        if (lookupCount > 1) {
          return [{ address: '127.0.0.1', family: 4 }];
        }
        return [{ address: '93.184.216.34', family: 4 }];
      },
      requestImpl: mockReq
    });

    assert.equal(lookupCount, 1);
    assert.deepEqual(pinnedIpsObserved, ['93.184.216.34']);
    assert.equal(result.statusCode, 200);
    assert.equal(mockReq.calls[0].servername, 'news.example.com');
  });

  it('revalidates redirect destinations and blocks redirects to internal/metadata endpoints or private DNS targets', async () => {
    const mockReq = createMockRequestImpl((opts) => {
      if (opts.hostname === 'public.example.com') {
        return {
          statusCode: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' }
        };
      }
      return { statusCode: 200, body: 'should never reach' };
    });

    await assert.rejects(
      () => safeFetchExternalUrl('https://public.example.com/go', {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: mockReq
      }),
      (err) => err.code === 'INVALID_OR_BLOCKED_URL'
    );

    assert.equal(mockReq.calls.length, 1);

    // Redirect to a hostname that resolves via DNS to 127.0.0.1 must also be blocked before connecting
    const dnsRedirectReq = createMockRequestImpl((opts) => {
      if (opts.hostname === 'public.example.com') {
        return {
          statusCode: 302,
          headers: { location: 'https://private-dns-target.example.com/secret' }
        };
      }
      return { statusCode: 200, body: 'should never reach' };
    });

    await assert.rejects(
      () => safeFetchExternalUrl('https://public.example.com/hop', {
        dnsLookup: async (host) => (
          host === 'private-dns-target.example.com'
            ? [{ address: '127.0.0.1', family: 4 }]
            : [{ address: '93.184.216.34', family: 4 }]
        ),
        requestImpl: dnsRedirectReq
      }),
      (err) => err.code === 'SSRF_DNS_BLOCKED'
    );

    assert.equal(dnsRedirectReq.calls.length, 1);
  });

  it('follows multiple safe public redirect hops up to maxRedirects and rejects excessive redirect loops', async () => {
    const mockReq = createMockRequestImpl((opts) => {
      if (opts.path === '/hop1') {
        return { statusCode: 301, headers: { location: 'https://public.example.com/hop2' } };
      }
      if (opts.path === '/hop2') {
        return { statusCode: 302, headers: { location: 'https://cdn.example.com/final' } };
      }
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/plain' },
        body: 'Final content after 2 hops'
      };
    });

    const okRes = await safeFetchExternalUrl('https://public.example.com/hop1', {
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      requestImpl: mockReq
    });
    assert.equal(okRes.finalUrl, 'https://cdn.example.com/final');
    assert.equal(okRes.redirectsFollowed, 2);
    assert.equal(okRes.body, 'Final content after 2 hops');

    const loopReq = createMockRequestImpl(() => ({
      statusCode: 302,
      headers: { location: 'https://public.example.com/loop' }
    }));

    await assert.rejects(
      () => safeFetchExternalUrl('https://public.example.com/loop', {
        maxRedirects: 2,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: loopReq
      }),
      (err) => err.code === 'TOO_MANY_REDIRECTS'
    );
  });

  it('enforces response size limit (header & stream), supported content types, and connect/total timeouts', async () => {
    // 1. Unsupported binary content type
    const binaryReq = createMockRequestImpl(() => ({
      statusCode: 200,
      headers: { 'content-type': 'application/octet-stream' },
      body: 'binary-payload'
    }));

    await assert.rejects(
      () => safeFetchExternalUrl('https://public.example.com/file.bin', {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: binaryReq
      }),
      (err) => err.code === 'UNSUPPORTED_CONTENT_TYPE'
    );

    // 2a. Oversized Content-Length header
    const headerHugeReq = createMockRequestImpl(() => ({
      statusCode: 200,
      headers: { 'content-type': 'text/plain', 'content-length': '5000' },
      body: 'small'
    }));

    await assert.rejects(
      () => safeFetchExternalUrl('https://public.example.com/header-huge.txt', {
        maxBytes: 1000,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: headerHugeReq
      }),
      (err) => err.code === 'RESPONSE_TOO_LARGE'
    );

    // 2b. Oversized streaming response
    const hugeReq = createMockRequestImpl(() => ({
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      chunks: ['A'.repeat(600), 'B'.repeat(600)]
    }));

    await assert.rejects(
      () => safeFetchExternalUrl('https://public.example.com/huge.txt', {
        maxBytes: 1000,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: hugeReq
      }),
      (err) => err.code === 'RESPONSE_TOO_LARGE'
    );

    // 3a. Connection timeout enforcement (socket never emits connect/response)
    const hangConnectReq = (options) => {
      const req = new EventEmitter();
      req.destroyed = false;
      req.write = () => {};
      req.destroy = () => {
        req.destroyed = true;
      };
      req.end = () => {};
      return req;
    };

    await assert.rejects(
      () => safeFetchExternalUrl('https://public.example.com/connect-hang', {
        connectTimeoutMs: 30,
        totalTimeoutMs: 500,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: hangConnectReq
      }),
      (err) => err.code === 'CONNECT_TIMEOUT'
    );

    // 3b. Total request timeout enforcement
    const slowReq = createMockRequestImpl(() => ({
      delayMs: 200,
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      body: 'too slow'
    }));

    await assert.rejects(
      () => safeFetchExternalUrl('https://public.example.com/slow', {
        connectTimeoutMs: 500,
        totalTimeoutMs: 40,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: slowReq
      }),
      (err) => err.code === 'REQUEST_TIMEOUT'
    );
  });
});
