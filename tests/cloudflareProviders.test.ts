import crypto from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../server.ts';
import { createOAuthState } from '../server/oauthHelpers.ts';
import { CF_API_BASE, cfRequest, getCfEnv, maskId } from '../server/providers/cloudflare/client.ts';
import { d1Query, kvGetJson } from '../server/providers/cloudflare/d1.ts';
import {
  encodeRfc3986,
  parseXmlTags,
  r2SignedRequest,
  sha256Hex,
} from '../server/providers/cloudflare/r2sig.ts';
import {
  createCloudflareDnsRecord,
  createR2Bucket,
  deleteCloudflareDnsRecord,
  ensureCloudflareZone,
  getCloudflareOverview,
  listR2Objects,
  putR2Object,
  purgeCloudflareCache,
} from '../server/providers/cloudflare/zonesDnsR2.ts';
import {
  getCloudflareEcosystemData,
  updateCloudflareAgentLeadStage,
} from '../server/providers/cloudflare/ecosystem.ts';
import { extractAdminSettings } from '../server/providers/cloudflare/extractors.ts';

/**
 * Hermetic unit + integration tests for the Cloudflare provider adapters
 * (client / d1 / r2sig / zonesDnsR2 / ecosystem / extractors) and the Google
 * OAuth callback route. Every outbound `fetch` is stubbed via vi.stubGlobal and
 * every credential comes from vi.stubEnv, restored after each test. No network
 * access, no DATABASE_URL, and the supertest request count stays far below
 * the 300 req / 15 min /api rate-limit budget.
 */

const ACCOUNT = 'acct1234567890abcdef';
const ZONE_ID = 'zone1234567890abcdef';
const API_TOKEN = 'cf-token-test-123';
const R2_KEY_ID = 'r2-access-key-id';
const R2_SECRET = 'r2-secret-access-key';
const R2_ENDPOINT = 'https://playbeat.r2.cloudflarestorage.com';
const R2_HOST = 'playbeat.r2.cloudflarestorage.com';
const TRON_WALLET = 'TLjfbTbpKvD7v1XtnnqCb4KQ3Ya8PUM5vA';

interface CapturedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyText: string;
}

/** JSON body helper for Cloudflare REST envelope responses. */
function cfJson(result: unknown, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ success: true, result, ...extra }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function cfError(status: number, message: string): Response {
  return new Response(JSON.stringify({ success: false, errors: [{ message }] }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain' } });
}

/**
 * Stubs the global fetch with a small router. Unmatched requests get a 404
 * Cloudflare-style error so accidental leaks surface clearly in assertions.
 */
function stubFetch(handler: (url: URL, call: CapturedCall) => Response | null | undefined): {
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fn = vi.fn(async (input: any, init?: any) => {
    const url = new URL(String(input));
    const headers = { ...((init?.headers || {}) as Record<string, string>) };
    const call: CapturedCall = {
      url: url.href,
      method: String(init?.method || 'GET'),
      headers,
      bodyText: typeof init?.body === 'string' ? init.body : String(init?.body ?? ''),
    };
    calls.push(call);
    const res = handler(url, call);
    if (res) return res;
    return cfError(404, `unstubbed fetch: ${url.pathname}`);
  });
  vi.stubGlobal('fetch', fn);
  return { calls };
}

function stubCfEnv(opts: { token?: boolean; account?: boolean; r2?: boolean; domain?: string } = {}) {
  if (opts.token !== false) vi.stubEnv('CLOUDFLARE_API_TOKEN', API_TOKEN);
  if (opts.account !== false) vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', ACCOUNT);
  if (opts.r2 !== false) {
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', R2_KEY_ID);
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', R2_SECRET);
    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', R2_ENDPOINT);
  }
  if (opts.domain) vi.stubEnv('CLOUDFLARE_ZONE_DOMAIN', opts.domain);
}

const R2_LIST_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult>
<Contents><Key>reports/2025 q1.pdf</Key><LastModified>2025-01-15T10:00:00.000Z</LastModified><Size>2048</Size></Contents>
<Contents><Key>logo.png</Key><LastModified>2025-02-01T08:30:00.000Z</LastModified><Size>91</Size></Contents>
</ListBucketResult>`;

beforeEach(() => {
  // Belt-and-braces hermeticity: keep the file-backed workspace store selected
  // even if the host environment leaks a stray Postgres/Mongo URL.
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('MONGODB_URI', '');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/* ------------------------------------------------------------------ */
/* server/providers/cloudflare/client.ts                               */
/* ------------------------------------------------------------------ */

describe('client.ts — env resolution, masking and cfRequest', () => {
  it('getCfEnv reports defaults when nothing is configured', () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '   ');
    const env = getCfEnv();
    expect(env.apiToken).toBe('');
    expect(env.accountId).toBe('');
    expect(env.domain).toBe('playbeat.digital');
    expect(env.r2Bucket).toBe('playbeat-digital-assets');
    expect(env.r2Endpoint).toBe('');
    expect(env.apiConfigured).toBe(false);
    expect(env.r2Configured).toBe(false);
  });

  it('getCfEnv trims values and strips trailing slashes from the R2 endpoint', () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', `  ${API_TOKEN}  `);
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', ` ${ACCOUNT} `);
    vi.stubEnv('CLOUDFLARE_ZONE_DOMAIN', 'shop.example ');
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', R2_KEY_ID);
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', R2_SECRET);
    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', `${R2_ENDPOINT}///`);
    vi.stubEnv('CLOUDFLARE_R2_BUCKET', 'assets-bucket');
    const env = getCfEnv();
    expect(env.apiToken).toBe(API_TOKEN);
    expect(env.accountId).toBe(ACCOUNT);
    expect(env.domain).toBe('shop.example');
    expect(env.r2Endpoint).toBe(R2_ENDPOINT);
    expect(env.r2Bucket).toBe('assets-bucket');
    expect(env.apiConfigured).toBe(true);
    expect(env.r2Configured).toBe(true);
  });

  it('maskId handles empty, short and long identifiers', () => {
    expect(maskId('')).toBe('Not configured');
    expect(maskId('12345678')).toBe('****');
    expect(maskId('abcdefghijklmnop')).toBe('abcd••••mnop');
  });

  it('cfRequest throws without an API token and never fetches', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    const { calls } = stubFetch(() => cfJson(null));
    await expect(cfRequest('/zones')).rejects.toThrow(
      'CLOUDFLARE_API_TOKEN is not configured in Settings > Secrets.',
    );
    expect(calls).toHaveLength(0);
  });

  it('cfRequest sends a Bearer-token GET and unwraps successful results', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', API_TOKEN);
    const { calls } = stubFetch((url) => {
      if (url.pathname === '/client/v4/zones') return cfJson([{ id: 'z1' }]);
      return null;
    });
    const res = await cfRequest<Array<{ id: string }>>('/zones');
    expect(res).toEqual({ success: true, result: [{ id: 'z1' }] });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toBe(`${CF_API_BASE}/zones`);
    expect(calls[0].headers['Authorization']).toBe(`Bearer ${API_TOKEN}`);
    expect(calls[0].bodyText).toBe('');
  });

  it('cfRequest POSTs a JSON body when one is supplied', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', API_TOKEN);
    const { calls } = stubFetch((url) => {
      if (url.pathname === '/client/v4/zones') return cfJson({ ok: true });
      return null;
    });
    const res = await cfRequest('/zones', { method: 'POST', body: { name: 'x' } });
    expect(res.result).toEqual({ ok: true });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(calls[0].bodyText)).toEqual({ name: 'x' });
  });

  it('cfRequest throws the API error message on non-ok responses', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', API_TOKEN);
    stubFetch(() => cfError(400, 'malformed zone request'));
    await expect(cfRequest('/zones')).rejects.toThrow('malformed zone request');
  });

  it('cfRequest falls back to a status-code message when the body is unparseable', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', API_TOKEN);
    stubFetch(() => textResponse('<html>gateway error</html>', 403));
    await expect(cfRequest('/zones')).rejects.toThrow('Cloudflare API error (403)');
  });

  it('cfRequest throws when the envelope reports success:false with 200', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', API_TOKEN);
    stubFetch(
      () =>
        new Response(JSON.stringify({ success: false, errors: [{ message: 'token not allowed' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    await expect(cfRequest('/zones')).rejects.toThrow('token not allowed');
  });

  it('cfRequest tolerates a JSON parse failure on an ok response', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', API_TOKEN);
    stubFetch(() => textResponse('not-json-at-all'));
    const res = await cfRequest('/zones');
    expect(res.success).toBe(true);
    expect(res.result).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* server/providers/cloudflare/d1.ts                                   */
/* ------------------------------------------------------------------ */

describe('d1.ts — d1Query and kvGetJson', () => {
  it('d1Query posts SQL with params and extracts the first result set', async () => {
    stubCfEnv();
    const { calls } = stubFetch((url) => {
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database/db-uuid-1/query`) {
        return cfJson([
          {
            results: [
              { id: 1, name: 'row-a' },
              { id: 2, name: 'row-b' },
            ],
          },
        ]);
      }
      return null;
    });
    const rows = await d1Query<{ id: number; name: string }>(
      ACCOUNT,
      'db-uuid-1',
      'SELECT * FROM t WHERE a = ?',
      [42],
    );
    expect(rows).toEqual([
      { id: 1, name: 'row-a' },
      { id: 2, name: 'row-b' },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].bodyText)).toEqual({ sql: 'SELECT * FROM t WHERE a = ?', params: [42] });
    expect(calls[0].headers['Authorization']).toBe(`Bearer ${API_TOKEN}`);
  });

  it('d1Query omits the params key when no params are given', async () => {
    stubCfEnv();
    const { calls } = stubFetch(() => cfJson([{ results: [{ c: 7 }] }]));
    const rows = await d1Query<{ c: number }>(ACCOUNT, 'db-uuid-1', 'SELECT COUNT(*) as c FROM t');
    expect(rows).toEqual([{ c: 7 }]);
    expect(JSON.parse(calls[0].bodyText)).toEqual({ sql: 'SELECT COUNT(*) as c FROM t' });
  });

  it('d1Query returns [] when the envelope carries no results', async () => {
    stubCfEnv();
    stubFetch(() => cfJson([]));
    await expect(d1Query(ACCOUNT, 'db-uuid-1', 'SELECT 1')).resolves.toEqual([]);
  });

  it('kvGetJson returns null without an API token', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    const { calls } = stubFetch(() => cfJson({ x: 1 }));
    await expect(kvGetJson(ACCOUNT, 'ns-1', 'orders:v1')).resolves.toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('kvGetJson returns null on 404 and on invalid JSON', async () => {
    stubCfEnv();
    stubFetch(() => textResponse('{"orders"', 404));
    await expect(kvGetJson(ACCOUNT, 'ns-1', 'pb:meta:config:v1')).resolves.toBeNull();
  });

  it('kvGetJson returns null when the body is not valid JSON', async () => {
    stubCfEnv();
    stubFetch(() => textResponse('<not-json>'));
    await expect(kvGetJson(ACCOUNT, 'ns-1', 'orders:v1')).resolves.toBeNull();
  });

  it('kvGetJson URL-encodes the key, sends the token and parses valid JSON', async () => {
    stubCfEnv();
    const { calls } = stubFetch((url) => {
      if (url.pathname.endsWith('/values/pb%3Ameta%3Aconfig%3Av1')) {
        return textResponse(JSON.stringify({ wabaId: 'waba-9' }));
      }
      return null;
    });
    const value = await kvGetJson<{ wabaId: string }>(ACCOUNT, 'ns-1', 'pb:meta:config:v1');
    expect(value).toEqual({ wabaId: 'waba-9' });
    expect(calls[0].url).toBe(
      `${CF_API_BASE}/accounts/${ACCOUNT}/storage/kv/namespaces/ns-1/values/pb%3Ameta%3Aconfig%3Av1`,
    );
    expect(calls[0].headers['Authorization']).toBe(`Bearer ${API_TOKEN}`);
  });
});

/* ------------------------------------------------------------------ */
/* server/providers/cloudflare/r2sig.ts                                */
/* ------------------------------------------------------------------ */

describe('r2sig.ts — SigV4 helpers and signed requests', () => {
  it('encodeRfc3986 percent-encodes RFC3986 special characters', () => {
    expect(encodeRfc3986("foo bar!*'()")).toBe('foo%20bar%21%2A%27%28%29');
    expect(encodeRfc3986('a/b:c~d')).toBe('a%2Fb%3Ac~d');
  });

  it('parseXmlTags returns every match and [] when absent', () => {
    const xml = '<r><Key>alpha</Key><x/><Key>beta</Key></r>';
    expect(parseXmlTags(xml, 'Key')).toEqual(['alpha', 'beta']);
    expect(parseXmlTags(xml, 'Missing')).toEqual([]);
  });

  it('sha256Hex matches node:crypto digest', () => {
    expect(sha256Hex('payload')).toBe(crypto.createHash('sha256').update('payload').digest('hex'));
  });

  it('r2SignedRequest throws when R2 credentials are not configured', async () => {
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', '');
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', '');
    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', '');
    const { calls } = stubFetch(() => cfJson(null));
    await expect(r2SignedRequest({ method: 'GET', bucket: 'my-bucket' })).rejects.toThrow(
      'Cloudflare R2 S3 credentials are not configured in Settings > Secrets.',
    );
    expect(calls).toHaveLength(0);
  });

  it('signs a GET with encoded canonical URI, sorted query and SigV4 headers', async () => {
    stubCfEnv({ r2: true });
    const { calls } = stubFetch((url) => {
      if (url.host === R2_HOST) return textResponse(R2_LIST_XML);
      return null;
    });
    const res = await r2SignedRequest({
      method: 'GET',
      bucket: 'my-bucket',
      key: 'folder with space/file (1).json',
      query: { 'max-keys': '50', 'list-type': '2', aaa: 'zzz' },
    });
    expect(res.ok).toBe(true);
    expect(res.text).toContain('<ListBucketResult>');

    const call = calls[0];
    // Canonical URI: bucket + RFC3986-encoded key segments.
    expect(call.url).toBe(
      `${R2_ENDPOINT}/my-bucket/folder%20with%20space/file%20%281%29.json?aaa=zzz&list-type=2&max-keys=50`,
    );
    expect(call.method).toBe('GET');
    // SigV4 authorization format.
    expect(call.headers['Authorization']).toMatch(
      new RegExp(
        `^AWS4-HMAC-SHA256 Credential=${R2_KEY_ID}/\\d{8}/auto/s3/aws4_request, ` +
          'SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$',
      ),
    );
    // Payload hash of the empty body.
    expect(call.headers['x-amz-content-sha256']).toBe(sha256Hex(''));
    expect(call.headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);
    expect(call.bodyText).toBe('');
  });

  it('signs a PUT with body passthrough, content-type and matching payload hash', async () => {
    stubCfEnv({ r2: true });
    const { calls } = stubFetch((url) => {
      if (url.host === R2_HOST) return textResponse('', 200);
      return null;
    });
    const body = JSON.stringify({ hello: 'world', n: 1 });
    const res = await r2SignedRequest({
      method: 'PUT',
      bucket: 'my-bucket',
      key: 'state/config.json',
      body,
      contentType: 'application/json',
    });
    expect(res.ok).toBe(true);

    const call = calls[0];
    expect(call.method).toBe('PUT');
    expect(call.bodyText).toBe(body);
    expect(call.headers['content-type']).toBe('application/json');
    expect(call.headers['x-amz-content-sha256']).toBe(sha256Hex(body));
    expect(call.headers['Authorization']).toMatch(
      new RegExp(
        `^AWS4-HMAC-SHA256 Credential=${R2_KEY_ID}/\\d{8}/auto/s3/aws4_request, ` +
          'SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$',
      ),
    );
  });

  it('produces a deterministic signature for a fixed clock', async () => {
    stubCfEnv({ r2: true });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-06-01T12:00:00Z'));
    const { calls } = stubFetch((url) => {
      if (url.host === R2_HOST) return textResponse('', 200);
      return null;
    });

    await r2SignedRequest({ method: 'PUT', bucket: 'my-bucket', key: 'a.bin', body: 'fixed' });
    const first = { auth: calls[0].headers['Authorization'], amz: calls[0].headers['x-amz-date'] };
    calls.length = 0;
    await r2SignedRequest({ method: 'PUT', bucket: 'my-bucket', key: 'a.bin', body: 'fixed' });

    expect(calls[0].headers['Authorization']).toBe(first.auth);
    expect(calls[0].headers['x-amz-date']).toBe('20250601T120000Z');
  });

  it('propagates non-ok statuses and the response text', async () => {
    stubCfEnv({ r2: true });
    stubFetch((url) => {
      if (url.host === R2_HOST) return textResponse('<Error><Code>NoSuchKey</Code></Error>', 404);
      return null;
    });
    const res = await r2SignedRequest({ method: 'GET', bucket: 'my-bucket', key: 'missing' });
    expect(res).toEqual({ ok: false, status: 404, text: '<Error><Code>NoSuchKey</Code></Error>' });
  });
});

/* ------------------------------------------------------------------ */
/* server/providers/cloudflare/zonesDnsR2.ts                           */
/* ------------------------------------------------------------------ */

describe('zonesDnsR2.ts — getCloudflareOverview', () => {
  it('returns the unconfigured shape without calling the API', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    const { calls } = stubFetch(() => cfJson(null));
    const ov = await getCloudflareOverview();
    expect(ov.apiConfigured).toBe(false);
    expect(ov.r2Configured).toBe(false);
    expect(ov.tokenVerified).toBe(false);
    expect(ov.accountIdMasked).toBe('Not configured');
    expect(ov.domain).toBe('playbeat.digital');
    expect(ov.r2EndpointHost).toBe('');
    expect(ov.activeBucket).toBe('playbeat-digital-assets');
    expect(ov.zone).toBeNull();
    expect(ov.dnsRecords).toEqual([]);
    expect(ov.r2Buckets).toEqual([]);
    expect(ov.r2Objects).toEqual([]);
    expect(ov.sslMode).toBe('full');
    expect(calls).toHaveLength(0);
  });

  it('merges token verification, zone, DNS, SSL, bucket list and R2 objects', async () => {
    stubCfEnv({ r2: true, domain: 'shop.example' });
    const { calls } = stubFetch((url, call) => {
      const p = url.pathname;
      if (p === `/client/v4/accounts/${ACCOUNT}/tokens/verify`) return cfJson({ status: 'active' });
      if (p === '/client/v4/zones' && url.searchParams.get('name') === 'shop.example') {
        return cfJson([
          {
            id: ZONE_ID,
            name: 'shop.example',
            status: 'active',
            name_servers: ['ns1.cloudflare.com'],
            plan: { name: 'Pro Plan' },
            paused: false,
          },
        ]);
      }
      if (p === `/client/v4/zones/${ZONE_ID}/dns_records`) {
        return cfJson([
          { id: 'rec1234567890ab', type: 'A', name: '@', content: '203.0.113.9', proxied: true, ttl: 1 },
        ]);
      }
      if (p === `/client/v4/zones/${ZONE_ID}/settings/ssl`) return cfJson({ value: 'strict' });
      if (p === `/client/v4/accounts/${ACCOUNT}/r2/buckets`) {
        return cfJson({ buckets: [{ name: 'other-bucket', creation_date: '2025-01-01T00:00:00Z' }] });
      }
      if (url.host === R2_HOST && call.method === 'GET') return textResponse(R2_LIST_XML);
      return null;
    });

    const ov = await getCloudflareOverview('shop.example');
    expect(ov.apiConfigured).toBe(true);
    expect(ov.tokenVerified).toBe(true);
    expect(ov.accountIdMasked).toBe(maskId(ACCOUNT));
    expect(ov.domain).toBe('shop.example');
    expect(ov.r2EndpointHost).toBe(R2_HOST);
    expect(ov.zone).toEqual({
      id: ZONE_ID,
      name: 'shop.example',
      status: 'active',
      nameServers: ['ns1.cloudflare.com'],
      planName: 'Pro Plan',
      paused: false,
    });
    expect(ov.dnsRecords).toEqual([
      { id: 'rec1234567890ab', type: 'A', name: '@', content: '203.0.113.9', proxied: true, ttl: 1 },
    ]);
    expect(ov.sslMode).toBe('strict');
    // activeBucket falls back to the first listed bucket when the default is absent.
    expect(ov.r2Buckets).toEqual([{ name: 'other-bucket', creationDate: '2025-01-01T00:00:00Z' }]);
    expect(ov.activeBucket).toBe('other-bucket');
    expect(ov.r2Objects).toEqual([
      { key: 'reports/2025 q1.pdf', size: 2048, lastModified: '2025-01-15T10:00:00.000Z' },
      { key: 'logo.png', size: 91, lastModified: '2025-02-01T08:30:00.000Z' },
    ]);
    expect(calls.some((c) => c.url.includes(`/accounts/${ACCOUNT}/tokens/verify`))).toBe(true);
  });

  it('keeps the first error and degrades when zone, bucket list and R2 list fail', async () => {
    stubCfEnv({ r2: true });
    stubFetch((url, call) => {
      const p = url.pathname;
      if (p === `/client/v4/accounts/${ACCOUNT}/tokens/verify`) return cfError(401, 'bad token');
      if (p === '/client/v4/zones') return cfError(500, 'zone lookup failed');
      if (p === `/client/v4/accounts/${ACCOUNT}/r2/buckets`) return cfError(403, 'no r2 permission');
      if (url.host === R2_HOST && call.method === 'GET') return textResponse('nope', 404);
      return null;
    });

    const ov = await getCloudflareOverview();
    expect(ov.tokenVerified).toBe(false);
    expect(ov.error).toBe('bad token'); // token error wins over the later zone error
    expect(ov.zone).toBeNull();
    expect(ov.dnsRecords).toEqual([]);
    expect(ov.r2Buckets).toEqual([]); // bucket-list fallback swallowed
    expect(ov.r2Objects).toEqual([]); // R2 list fallback swallowed
    expect(ov.sslMode).toBe('full');
  });

  it('reports an inactive token and a missing zone without errors', async () => {
    stubCfEnv({ r2: false });
    stubFetch((url) => {
      const p = url.pathname;
      if (p === `/client/v4/accounts/${ACCOUNT}/tokens/verify`) return cfJson({ status: 'inactive' });
      if (p === '/client/v4/zones') return cfJson([]);
      if (p === `/client/v4/accounts/${ACCOUNT}/r2/buckets`) return cfJson({ buckets: [] });
      return null;
    });

    const ov = await getCloudflareOverview('gone.example');
    expect(ov.tokenVerified).toBe(false);
    expect(ov.zone).toBeNull();
    expect(ov.error).toBeUndefined();
    expect(ov.r2Buckets).toEqual([]);
    // r2 not configured -> object listing skipped entirely.
    expect(ov.r2Objects).toEqual([]);
  });
});

describe('zonesDnsR2.ts — zones and DNS mutation', () => {
  it('ensureCloudflareZone throws when unconfigured or the domain is invalid', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    await expect(ensureCloudflareZone()).rejects.toThrow(
      'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be configured in Settings > Secrets.',
    );

    stubCfEnv();
    await expect(ensureCloudflareZone('not_a_domain')).rejects.toThrow(
      'Enter a valid root domain name (e.g., playbeat.digital).',
    );
  });

  it('ensureCloudflareZone returns an existing zone without creating one', async () => {
    stubCfEnv();
    const { calls } = stubFetch((url) => {
      if (url.pathname === '/client/v4/zones' && url.searchParams.get('name') === 'acme.example') {
        return cfJson([
          {
            id: ZONE_ID,
            name: 'acme.example',
            status: 'active',
            name_servers: ['ns1.cloudflare.com'],
            plan: { name: 'Free' },
            paused: true,
          },
        ]);
      }
      return null;
    });
    const zone = await ensureCloudflareZone('acme.example');
    expect(zone).toEqual({
      id: ZONE_ID,
      name: 'acme.example',
      status: 'active',
      nameServers: ['ns1.cloudflare.com'],
      planName: 'Free',
      paused: true,
    });
    expect(calls).toHaveLength(1); // no POST /zones
    expect(calls[0].method).toBe('GET');
  });

  it('ensureCloudflareZone creates the zone with the documented POST body', async () => {
    stubCfEnv();
    const { calls } = stubFetch((url, call) => {
      if (url.pathname === '/client/v4/zones' && call.method === 'GET') return cfJson([]);
      if (url.pathname === '/client/v4/zones' && call.method === 'POST') {
        return cfJson({
          id: 'zone0000000000new',
          name: 'acme.example',
          status: 'pending',
          name_servers: ['ns2.cloudflare.com'],
          plan: undefined,
          paused: false,
        });
      }
      return null;
    });
    const zone = await ensureCloudflareZone('ACME.Example');
    expect(zone.name).toBe('acme.example');
    expect(zone.status).toBe('pending');
    expect(zone.planName).toBe('Cloudflare Edge');
    expect(zone.nameServers).toEqual(['ns2.cloudflare.com']);

    const post = calls.find((c) => c.method === 'POST')!;
    expect(JSON.parse(post.bodyText)).toEqual({
      name: 'acme.example',
      account: { id: ACCOUNT },
      type: 'full',
      jump_start: true,
    });
  });

  it('createCloudflareDnsRecord validates zone id, type and required fields', async () => {
    stubCfEnv();
    await expect(
      createCloudflareDnsRecord('bad', { type: 'A', name: 'a', content: '1.2.3.4' }),
    ).rejects.toThrow('Invalid Cloudflare zone ID.');

    await expect(
      createCloudflareDnsRecord(ZONE_ID, { type: 'SRV', name: 'a', content: 'x' }),
    ).rejects.toThrow('Unsupported DNS record type.');

    await expect(
      createCloudflareDnsRecord(ZONE_ID, { type: 'A', name: '  ', content: '1.2.3.4' }),
    ).rejects.toThrow('DNS record name and target content are required.');
  });

  it('createCloudflareDnsRecord forces proxied=false for TXT/MX/NS and maps the result', async () => {
    stubCfEnv();
    const { calls } = stubFetch((_url, call) => {
      if (call.bodyText) {
        const posted = JSON.parse(call.bodyText);
        return cfJson({
          id: 'rec1234567890ab',
          type: posted.type,
          name: posted.name,
          content: posted.content,
          proxied: false,
          ttl: 1,
        });
      }
      return null;
    });
    const rec = await createCloudflareDnsRecord(ZONE_ID, {
      type: 'TXT',
      name: 'acme.example',
      content: 'v=spf1',
      proxied: true,
      ttl: 300,
    });
    expect(rec).toEqual({
      id: 'rec1234567890ab',
      type: 'TXT',
      name: 'acme.example',
      content: 'v=spf1',
      proxied: false,
      ttl: 1,
    });
    expect(JSON.parse(calls[0].bodyText).proxied).toBe(false);

    // MX also forced unproxied; A records honour the requested flag.
    const mx = await createCloudflareDnsRecord(ZONE_ID, {
      type: 'MX',
      name: 'acme.example',
      content: 'mail.acme.example',
      proxied: true,
    });
    expect(mx.type).toBe('MX');
    expect(JSON.parse(calls[1].bodyText).proxied).toBe(false);
  });

  it('createCloudflareDnsRecord keeps proxied for A records and applies the ttl default', async () => {
    stubCfEnv();
    const { calls } = stubFetch(() =>
      cfJson({
        id: 'rec1234567890ab',
        type: 'A',
        name: 'acme.example',
        content: '1.1.1.1',
        proxied: true,
        ttl: 300,
      }),
    );
    const rec = await createCloudflareDnsRecord(ZONE_ID, {
      type: 'A',
      name: 'acme.example',
      content: '1.1.1.1',
      proxied: true,
      ttl: 0,
    });
    expect(rec.proxied).toBe(true);
    const body = JSON.parse(calls[0].bodyText);
    expect(body.proxied).toBe(true);
    expect(body.ttl).toBe(1);
  });

  it('deleteCloudflareDnsRecord validates ids, then issues the DELETE', async () => {
    stubCfEnv();
    await expect(deleteCloudflareDnsRecord('short', 'rec1234567890ab')).rejects.toThrow(
      'Invalid zone or record identifier.',
    );
    await expect(deleteCloudflareDnsRecord(ZONE_ID, 'no!')).rejects.toThrow(
      'Invalid zone or record identifier.',
    );

    const { calls } = stubFetch((url) => {
      if (url.pathname === `/client/v4/zones/${ZONE_ID}/dns_records/rec1234567890ab`) return cfJson(null);
      return null;
    });
    await expect(deleteCloudflareDnsRecord(ZONE_ID, 'rec1234567890ab')).resolves.toBeUndefined();
    expect(calls[0].method).toBe('DELETE');
  });

  it('purgeCloudflareCache validates the zone id and posts purge_everything', async () => {
    stubCfEnv();
    await expect(purgeCloudflareCache('nope')).rejects.toThrow('Invalid Cloudflare zone ID.');
    const { calls } = stubFetch((url) => {
      if (url.pathname === `/client/v4/zones/${ZONE_ID}/purge_cache`) return cfJson(null);
      return null;
    });
    await expect(purgeCloudflareCache(ZONE_ID)).resolves.toBeUndefined();
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].bodyText)).toEqual({ purge_everything: true });
  });
});

describe('zonesDnsR2.ts — R2 buckets and objects', () => {
  it('createR2Bucket rejects invalid names', async () => {
    stubCfEnv();
    await expect(createR2Bucket('ab')).rejects.toThrow(
      'Bucket name must be 3-63 lowercase letters, digits, or hyphens.',
    );
    await expect(createR2Bucket('UPPER_case')).rejects.toThrow(
      'Bucket name must be 3-63 lowercase letters, digits, or hyphens.',
    );
  });

  it('createR2Bucket uses the REST API when configured', async () => {
    stubCfEnv();
    const { calls } = stubFetch((url) => {
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/r2/buckets`) return cfJson(null);
      return null;
    });
    await expect(createR2Bucket(' My-Bucket ')).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].bodyText)).toEqual({ name: 'my-bucket' });
  });

  it('createR2Bucket falls back to an S3-style PUT when no API token exists', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', R2_KEY_ID);
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', R2_SECRET);
    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', R2_ENDPOINT);
    const { calls } = stubFetch((url) => {
      if (url.host === R2_HOST && url.pathname === '/my-bucket') return textResponse('', 200);
      return null;
    });
    await expect(createR2Bucket('my-bucket')).resolves.toBeUndefined();
    expect(calls[0].method).toBe('PUT');
    expect(calls[0].url).toBe(`${R2_ENDPOINT}/my-bucket`);
    expect(calls[0].headers['Authorization']).toMatch(/^AWS4-HMAC-SHA256 Credential=/);
  });

  it('createR2Bucket surfaces S3 fallback failures', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', R2_KEY_ID);
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', R2_SECRET);
    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', R2_ENDPOINT);
    stubFetch((url) => {
      if (url.host === R2_HOST) return textResponse('Forbidden', 403);
      return null;
    });
    await expect(createR2Bucket('my-bucket')).rejects.toThrow('Unable to create R2 bucket (403).');
  });

  it('listR2Objects validates the bucket name and parses the ListObjectsV2 XML', async () => {
    stubCfEnv({ r2: true });
    await expect(listR2Objects('bad_bucket!')).rejects.toThrow('Invalid R2 bucket name.');

    const { calls } = stubFetch((url) => {
      if (url.host === R2_HOST && url.pathname === '/my-bucket') return textResponse(R2_LIST_XML);
      return null;
    });
    const objects = await listR2Objects('My-Bucket');
    expect(objects).toEqual([
      { key: 'reports/2025 q1.pdf', size: 2048, lastModified: '2025-01-15T10:00:00.000Z' },
      { key: 'logo.png', size: 91, lastModified: '2025-02-01T08:30:00.000Z' },
    ]);
    expect(calls[0].url).toBe(`${R2_ENDPOINT}/my-bucket?list-type=2&max-keys=50`);
  });

  it('listR2Objects maps unknown blocks to safe defaults and throws on failure status', async () => {
    stubCfEnv({ r2: true });
    stubFetch((url) => {
      if (url.host === R2_HOST) {
        return textResponse(
          '<ListBucketResult><Contents><Size>not-a-number</Size></Contents></ListBucketResult>',
        );
      }
      return null;
    });
    const objects = await listR2Objects('my-bucket');
    expect(objects).toEqual([{ key: 'unknown', size: NaN, lastModified: '' }]);

    stubFetch((url) => {
      if (url.host === R2_HOST) return textResponse('AccessDenied', 404);
      return null;
    });
    await expect(listR2Objects('my-bucket')).rejects.toThrow('R2 list failed (404)');
  });

  it('putR2Object validates bucket and key shape', async () => {
    stubCfEnv({ r2: true });
    await expect(putR2Object('AB', 'ok/key.json', 'x')).rejects.toThrow('Invalid R2 bucket name.');
    await expect(putR2Object('my-bucket', 'a/../b.json', 'x')).rejects.toThrow('Invalid R2 object key.');
    await expect(putR2Object('my-bucket', 'bad key!.json', 'x')).rejects.toThrow('Invalid R2 object key.');
    await expect(putR2Object('my-bucket', '   ', 'x')).rejects.toThrow('Invalid R2 object key.');
  });

  it('putR2Object uploads the body with the signed PUT and maps failure statuses', async () => {
    stubCfEnv({ r2: true });
    const { calls } = stubFetch((url) => {
      if (url.host === R2_HOST) return textResponse('', 200);
      return null;
    });
    const body = '{"hello":"playbeat"}';
    await expect(putR2Object('My-Bucket', '/lead-1.json', body)).resolves.toBeUndefined();
    expect(calls[0].method).toBe('PUT');
    expect(calls[0].url).toBe(`${R2_ENDPOINT}/my-bucket/lead-1.json`);
    expect(calls[0].bodyText).toBe(body);
    expect(calls[0].headers['content-type']).toBe('application/json');
    expect(calls[0].headers['x-amz-content-sha256']).toBe(sha256Hex(body));

    stubFetch((url) => {
      if (url.host === R2_HOST) return textResponse('NoSuchBucket', 500);
      return null;
    });
    await expect(putR2Object('my-bucket', 'lead-1.json', body)).rejects.toThrow(
      'R2 upload failed (500). Ensure bucket "my-bucket" exists.',
    );
  });
});

/* ------------------------------------------------------------------ */
/* server/providers/cloudflare/ecosystem.ts + extractors.ts             */
/* ------------------------------------------------------------------ */

const SALES_UUID = 'uuid-sales-agent-1';
const CRM_UUID = 'uuid-crm-1';
const ADMIN_UUID = 'uuid-admin-1';
const KV_NS = 'kv-ns-0001';

/**
 * Full-fidelity Cloudflare router for one ecosystem snapshot: zones, D1
 * databases, KV namespaces, workers, per-SQL D1 rows and KV values.
 */
function stubEcosystemFetch() {
  return stubFetch((url, call) => {
    const p = url.pathname;
    if (p === '/client/v4/zones' && url.searchParams.get('per_page') === '50') {
      return cfJson([
        {
          id: 'zone1111111111111',
          name: 'playbeat.digital',
          status: 'active',
          name_servers: ['ns1.cloudflare.com'],
          plan: { name: 'Pro' },
          paused: false,
        },
      ]);
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/d1/database` && call.method === 'GET') {
      return cfJson([
        {
          uuid: SALES_UUID,
          name: 'playbeat-sales-agent',
          file_size: 2048,
          created_at: '2025-01-01T00:00:00Z',
        },
        { uuid: CRM_UUID, name: 'playbeat-crm', file_size: 4096, created_at: '2025-01-02T00:00:00Z' },
        { uuid: ADMIN_UUID, name: 'playbeat-admin-db', file_size: 512 },
      ]);
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/storage/kv/namespaces`) {
      return cfJson([{ id: KV_NS, title: 'playbeat-digital-kv' }]);
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/workers/scripts`) {
      return cfJson([
        { id: 'worker-1', routes: [{ pattern: 'x' }, { pattern: 'y' }] },
        { id: 'worker-2', routes: null },
      ]);
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/d1/database/${SALES_UUID}/query` && call.method === 'POST') {
      const sql = JSON.parse(call.bodyText).sql as string;
      if (sql.includes('FROM leads')) {
        return cfJson([
          {
            results: [
              {
                id: 'PB-L-1001',
                business: 'Acme Logistics',
                industry: 'Logistics',
                country: 'KE',
                website: 'https://acme.example',
                channel: 'WhatsApp',
                email: 'buyer@acme.example',
                decision_name: 'Jane Doe',
                decision_role: 'CEO',
                primary_sku: 'consulting',
                score: 88,
                stage: 'payment',
                expected_value: 1200,
                observation: 'Verified buyer — official wallet ' + TRON_WALLET,
                notes: 'Prefers USDT settlement',
                last_contacted: '2025-01-01',
                next_follow_up: '2025-02-01T09:00:00.000Z',
                created_at: '2025-01-02T10:00:00.000Z',
              },
              {
                id: 'PB-L-9999',
                business: 'Probe Corp',
                email: 'flood1@example.com',
                stage: 'new',
                created_at: '2025-01-03T10:00:00.000Z',
              },
            ],
          },
        ]);
      }
      if (sql.includes('FROM quotes')) {
        return cfJson([
          {
            results: [
              {
                id: 'Q-1',
                lead_id: 'PB-L-1001',
                sku: 'Consulting',
                price: 500,
                status: 'issued',
                reference: 'REF-1',
                created_at: '2025-01-03',
                sent_at: '2025-01-04',
              },
            ],
          },
        ]);
      }
      if (sql.includes('FROM outreach')) {
        return cfJson([
          {
            results: [
              {
                id: 'O-1',
                lead_id: 'PB-L-1001',
                kind: 'email',
                channel: 'email',
                subject: 'Intro',
                status: 'sent',
                created_at: '2025-01-05',
                sent_at: null,
              },
            ],
          },
        ]);
      }
      if (sql.includes('FROM payments')) {
        return cfJson([
          {
            results: [
              {
                id: 'P-1',
                quote_id: 'Q-1',
                reference: 'REF-1',
                txid: 'tx9f2',
                network: 'TRON-TRC20',
                amount_expected: 500,
                amount_onchain: 495.5,
                status: 'confirmed',
                detail: 'onchain',
                created_at: '2025-01-06',
              },
            ],
          },
        ]);
      }
      return null;
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/d1/database/${CRM_UUID}/query` && call.method === 'POST') {
      const sql = JSON.parse(call.bodyText).sql as string;
      if (sql.includes('FROM "Lead"')) {
        return cfJson([
          {
            results: [
              {
                id: 'crm-1',
                businessName: 'CRM Co',
                contactPerson: 'Sam Smith',
                email: 'sam@crmco.example',
                whatsapp: '+254700000000',
                phone: '+254700000000',
                country: 'US',
                industry: 'Retail',
                status: 'won',
                score: 70,
                emailVerified: 1,
                whatsappAvailable: 1,
                notes: 'Repeat buyer',
                createdAt: '2025-01-07T08:00:00.000Z',
              },
              {
                id: 'crm-2',
                businessName: 'Probe Lead',
                email: 'x@example.com',
                notes: '',
                createdAt: '2025-01-08T08:00:00.000Z',
              },
            ],
          },
        ]);
      }
      if (sql.includes('COUNT(*) as c FROM "Conversation"')) return cfJson([{ results: [{ c: 12 }] }]);
      if (sql.includes('COUNT(*) as c FROM "Message"')) return cfJson([{ results: [{ c: 34 }] }]);
      if (sql.includes('COUNT(*) as c FROM "PhoneNumber"')) return cfJson([{ results: [{ c: 2 }] }]);
      if (sql.includes('COUNT(*) as c FROM "Integration"')) return cfJson([{ results: [{ c: 1 }] }]);
      if (sql.includes('FROM "AuditLog"')) {
        return cfJson([
          {
            results: [
              {
                id: 'audit-0001-aaaa',
                userName: 'Admin',
                action: 'login',
                entity: 'auth',
                details: 'signed in',
                ip: '10.0.0.1',
                createdAt: '2025-01-08T09:00:00Z',
              },
              {
                id: 'audit-0002-bbbb',
                userName: 'probe tester',
                action: 'login',
                entity: 'auth',
                details: '',
                ip: '10.0.0.2',
                createdAt: '2025-01-08T09:05:00Z',
              },
            ],
          },
        ]);
      }
      return null;
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/d1/database/${ADMIN_UUID}/query` && call.method === 'POST') {
      return cfJson([
        {
          results: [
            {
              key: 'payment_instructions',
              value:
                'Bank: HSBC Hong Kong\nBeneficiary: PlayBeat Ltd\ne-wallet: PB-EWALLET-99\nThank you for your business.',
            },
          ],
        },
      ]);
    }
    if (p.startsWith(`/client/v4/accounts/${ACCOUNT}/storage/kv/namespaces/${KV_NS}/values/`)) {
      const key = decodeURIComponent(p.split('/values/')[1]);
      if (key === 'pb:meta:config:v1') {
        return textResponse(
          JSON.stringify({ wabaId: 'waba-1', waPhoneNumberId: 'phone-1', datasetId: 'ds-1' }),
        );
      }
      if (key === 'pb:admin:channels:v1') {
        return textResponse(
          JSON.stringify({
            facebook: { connected: true, connectedEmail: 'meta@example.org', accountId: 'act-777' },
          }),
        );
      }
      if (key === 'pb:admin:meta-logs:v1') {
        return textResponse(
          JSON.stringify([
            {
              id: 'ml-1',
              timestamp: '2025-01-09T10:00:00Z',
              channel: 'whatsapp',
              eventName: 'messages',
              status: 'delivered',
              detail: 'ok',
              entityRef: 'wa-123',
              eventId: 'ev-1',
            },
            {
              id: 'ml-2',
              timestamp: '2025-01-09T10:01:00Z',
              channel: 'whatsapp',
              eventName: 'messages',
              status: 'failed',
              detail: 'probe run',
              entityRef: 'probe-flow',
              eventId: 'ev-2',
            },
            {
              id: 'ml-3',
              timestamp: '2025-01-09T10:02:00Z',
              channel: 'whatsapp',
              eventName: 'messages',
              status: 'read',
              detail: 'third',
              entityRef: 'wa-456',
              eventId: 'ev-3',
            },
          ]),
        );
      }
      if (key === 'orders:v1') {
        return textResponse(
          JSON.stringify({
            orders: [
              {
                orderId: 'ORD-1',
                customerEmail: 'a@shop.example',
                customerMobile: '+254700111222',
                paymentRail: 'USDT',
                manualChannel: 'WhatsApp',
                totalUsd: 100,
                status: 'PAID',
                createdAt: '2025-01-09',
              },
              {
                orderId: 'ORD-2',
                customerEmail: 'c@shop.example',
                customerMobile: '',
                paymentRail: 'bank_transfer',
                totalUsd: 50,
                status: 'pending',
                createdAt: '2025-01-10',
              },
              {
                orderId: 'ORD-3',
                customerEmail: 'flood3@example.com',
                customerMobile: '',
                paymentRail: 'USDT',
                totalUsd: 999,
                status: 'PAID',
                createdAt: '2025-01-11',
              },
            ],
          }),
        );
      }
      return null;
    }
    return null;
  });
}

describe('ecosystem.ts — getCloudflareEcosystemData', () => {
  it('returns the empty merged shape when unconfigured', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    const { calls } = stubFetch(() => cfJson(null));
    const data = await getCloudflareEcosystemData();
    expect(data.configured).toBe(false);
    expect(data.verifiedAt).toBeNull();
    expect(data.zones).toEqual([]);
    expect(data.d1Databases).toEqual([]);
    expect(data.workers).toEqual([]);
    expect(data.crm.leads).toEqual([]);
    expect(data.crm.quotes).toEqual([]);
    expect(data.crm.outreach).toEqual([]);
    expect(data.crm.skippedProbeLeadsCount).toBe(0);
    expect(data.whatsapp.configured).toBe(false);
    expect(data.whatsapp.d1ConversationsCount).toBe(0);
    expect(data.wallets.rails).toEqual([]);
    expect(data.wallets.payments).toEqual([]);
    expect(data.wallets.orders).toEqual([]);
    expect(data.wallets.verifiedUsdtBalance).toBe(0);
    expect(data.wallets.settledUsdOrders).toBe(0);
    expect(data.audits).toEqual([]);
    expect(data.whatsapp.source).toBe('Cloudflare D1 (playbeat-crm) + KV (playbeat-digital-kv)');
    expect(calls).toHaveLength(0);
  });

  it('merges zones, databases, workers and every extractor slice into one snapshot', async () => {
    stubCfEnv();
    const { calls } = stubEcosystemFetch();
    const data = await getCloudflareEcosystemData();

    expect(data.configured).toBe(true);
    expect(typeof data.verifiedAt).toBe('string');
    expect(data.error).toBeUndefined();

    // Top-level inventory.
    expect(data.zones).toEqual([
      {
        id: 'zone1111111111111',
        name: 'playbeat.digital',
        status: 'active',
        nameServers: ['ns1.cloudflare.com'],
        planName: 'Pro',
        paused: false,
      },
    ]);
    expect(data.d1Databases).toEqual([
      { uuid: SALES_UUID, name: 'playbeat-sales-agent', fileSize: 2048, createdAt: '2025-01-01T00:00:00Z' },
      { uuid: CRM_UUID, name: 'playbeat-crm', fileSize: 4096, createdAt: '2025-01-02T00:00:00Z' },
      { uuid: ADMIN_UUID, name: 'playbeat-admin-db', fileSize: 512, createdAt: '' },
    ]);
    expect(data.workers).toEqual([
      { id: 'worker-1', routesCount: 2 },
      { id: 'worker-2', routesCount: 0 },
    ]);

    // Sales-agent leads: probe row skipped, TRON wallet discovered from notes.
    expect(data.crm.leads).toHaveLength(2);
    const agentLead = data.crm.leads[0];
    expect(agentLead).toMatchObject({
      externalId: 'PB-L-1001',
      name: 'Jane Doe',
      company: 'Acme Logistics',
      email: 'buyer@acme.example',
      phone: 'WhatsApp',
      country: 'KE',
      industry: 'Logistics',
      stage: 'Proposal', // agent stage 'payment' maps to Proposal
      score: 88,
      dealValue: 1200,
      enriched: true,
      whatsappVerified: true,
      followUp: '2025-02-01',
      createdAt: '2025-01-02',
      website: 'https://acme.example',
      source: 'Cloudflare D1 · playbeat-sales-agent',
    });
    expect(agentLead.notes).toContain('official wallet ' + TRON_WALLET);
    expect(typeof agentLead.id).toBe('number');

    // CRM lead mapping.
    const crmLead = data.crm.leads[1];
    expect(crmLead).toMatchObject({
      externalId: 'crm-1',
      name: 'Sam Smith',
      company: 'CRM Co',
      email: 'sam@crmco.example',
      phone: '+254700000000',
      stage: 'Won',
      dealValue: 0,
      enriched: true,
      whatsappVerified: true,
      source: 'Cloudflare D1 · playbeat-crm',
    });
    expect(data.crm.skippedProbeLeadsCount).toBe(2); // one sales-agent + one CRM probe row

    // Quotes and outreach mapping.
    expect(data.crm.quotes).toEqual([
      {
        id: 'Q-1',
        leadId: 'PB-L-1001',
        sku: 'Consulting',
        price: 500,
        status: 'issued',
        reference: 'REF-1',
        createdAt: '2025-01-03',
        sentAt: '2025-01-04',
        source: 'Cloudflare D1 · playbeat-sales-agent',
      },
    ]);
    expect(data.crm.outreach).toEqual([
      {
        id: 'O-1',
        leadId: 'PB-L-1001',
        kind: 'email',
        channel: 'email',
        subject: 'Intro',
        status: 'sent',
        createdAt: '2025-01-05',
        sentAt: null,
        source: 'Cloudflare D1 · playbeat-sales-agent',
      },
    ]);

    // Wallets: payments sum feeds the TRON rail balance; admin settings add bank + e-wallet.
    expect(data.wallets.payments).toHaveLength(1);
    expect(data.wallets.payments[0]).toMatchObject({
      id: 'P-1',
      quoteId: 'Q-1',
      txid: 'tx9f2',
      network: 'TRON-TRC20',
      amountExpected: 500,
      amountOnchain: 495.5,
      status: 'confirmed',
    });
    expect(data.wallets.verifiedUsdtBalance).toBe(495.5);
    const tronRail = data.wallets.rails.find((r) => r.type === 'tron_trc20');
    expect(tronRail).toMatchObject({
      id: 'cf-tron-trc20',
      addressOrAccount: TRON_WALLET,
      networkOrRouting: 'TRON (TRC-20 USDT)',
      currency: 'USDT',
      confirmedBalance: 495.5,
      source: 'Cloudflare D1 · playbeat-sales-agent',
    });
    const bankRail = data.wallets.rails.find((r) => r.type === 'bank_transfer');
    expect(bankRail).toMatchObject({
      id: 'cf-bank-settlement',
      addressOrAccount: 'HSBC Hong Kong',
      currency: 'USD',
      source: 'Cloudflare D1 · playbeat-admin-db',
    });
    const ewalletRail = data.wallets.rails.find((r) => r.type === 'ewallet');
    expect(ewalletRail).toMatchObject({
      id: 'cf-ewallet-settlement',
      addressOrAccount: 'PB-EWALLET-99',
      source: 'Cloudflare D1 · playbeat-admin-db',
    });
    expect(data.wallets.rails).toHaveLength(3);

    // WhatsApp + KV slices.
    expect(data.whatsapp.configured).toBe(true);
    expect(data.whatsapp.wabaId).toBe('waba-1');
    expect(data.whatsapp.waPhoneNumberId).toBe('phone-1');
    expect(data.whatsapp.datasetId).toBe('ds-1');
    expect(data.whatsapp.metaAppConnected).toBe(true);
    expect(data.whatsapp.metaAppEmail).toBe('meta@example.org');
    expect(data.whatsapp.metaDatasetId).toBe('act-777');
    expect(data.whatsapp.d1ConversationsCount).toBe(12);
    expect(data.whatsapp.d1MessagesCount).toBe(34);
    expect(data.whatsapp.d1PhoneNumbersCount).toBe(2);
    expect(data.whatsapp.d1IntegrationsCount).toBe(1);
    expect(data.whatsapp.recentMetaLogs).toHaveLength(2); // probe meta-log filtered out
    expect(data.whatsapp.recentMetaLogs[0]).toMatchObject({
      id: 'ml-1',
      status: 'delivered',
      channel: 'whatsapp',
    });

    // Orders: probe skipped, PAID sum computed.
    expect(data.wallets.orders).toHaveLength(2);
    expect(data.wallets.orders[0]).toMatchObject({
      orderId: 'ORD-1',
      customerEmail: 'a@shop.example',
      customerMobile: '+254700111222',
      paymentRail: 'USDT',
      channel: 'WhatsApp',
      totalUsd: 100,
      status: 'PAID',
      source: 'Cloudflare KV · playbeat-digital-kv',
    });
    expect(data.wallets.orders[1].channel).toBe('bank_transfer');
    expect(data.wallets.settledUsdOrders).toBe(100);

    // Audits: probe actor filtered.
    expect(data.audits).toHaveLength(1);
    expect(data.audits[0]).toMatchObject({
      id: 'audit-0001-aaa',
      time: '2025-01-08 09:00',
      actor: 'Admin',
      action: 'login · auth (signed in)',
      ip: '10.0.0.1',
      severity: 'info',
    });

    // The four inventory calls plus every per-source query were all stubbed.
    expect(calls.length).toBeGreaterThan(15);
    expect(calls.every((c) => c.url.startsWith('https://api.cloudflare.com/'))).toBe(true);
  });

  it('extractAdminSettings degrades to no rails when the settings query fails', async () => {
    stubCfEnv();
    stubFetch((url) => {
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database/${ADMIN_UUID}/query`) {
        return cfError(500, 'd1 unavailable');
      }
      return null;
    });
    const target = {
      wallets: { rails: [], payments: [], orders: [], verifiedUsdtBalance: 0, settledUsdOrders: 0 },
    } as any;
    await expect(
      extractAdminSettings({ accountId: ACCOUNT } as any, { uuid: ADMIN_UUID }, target),
    ).resolves.toBeUndefined();
    expect(target.wallets.rails).toEqual([]);
  });
});

describe('ecosystem.ts — updateCloudflareAgentLeadStage', () => {
  it('returns false when unconfigured or the external id is malformed', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    const { calls } = stubFetch(() => cfJson(null));
    await expect(updateCloudflareAgentLeadStage('PB-L-1', 'Qualified')).resolves.toBe(false);

    stubCfEnv();
    await expect(updateCloudflareAgentLeadStage('not-a-lead-id', 'Qualified')).resolves.toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('returns false when no playbeat-sales-agent database exists', async () => {
    stubCfEnv();
    stubFetch((url) => {
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database`) {
        return cfJson([{ uuid: 'uuid-other', name: 'unrelated-db' }]);
      }
      return null;
    });
    await expect(updateCloudflareAgentLeadStage('PB-L-42', 'Won')).resolves.toBe(false);
  });

  it('updates the stage via D1 and returns true on success', async () => {
    stubCfEnv();
    const { calls } = stubFetch((url, call) => {
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database` && call.method === 'GET') {
        return cfJson([{ uuid: SALES_UUID, name: 'playbeat-sales-agent' }]);
      }
      if (
        url.pathname === `/client/v4/accounts/${ACCOUNT}/d1/database/${SALES_UUID}/query` &&
        call.method === 'POST'
      ) {
        return cfJson([{ results: [] }]);
      }
      return null;
    });
    await expect(updateCloudflareAgentLeadStage('PB-L-42', 'Qualified')).resolves.toBe(true);
    const update = calls.find((c) => c.method === 'POST')!;
    expect(JSON.parse(update.bodyText)).toEqual({
      sql: 'UPDATE leads SET stage = ? WHERE id = ?',
      params: ['Qualified', 'PB-L-42'],
    });
  });

  it('returns false when the Cloudflare API call throws', async () => {
    stubCfEnv();
    stubFetch(() => {
      throw new Error('network down');
    });
    await expect(updateCloudflareAgentLeadStage('PB-L-42', 'Won')).resolves.toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* server/routes/auth.ts — OAuth URL, callback, status, logout, GCP    */
/* ------------------------------------------------------------------ */

const APP_URL = 'http://localhost:5173';
const CLIENT_ID = 'google-client-id-123';
const CLIENT_SECRET = 'google-client-secret-456';

function stubGoogleEnv() {
  vi.stubEnv('GOOGLE_CLIENT_ID', CLIENT_ID);
  vi.stubEnv('GOOGLE_CLIENT_SECRET', CLIENT_SECRET);
  vi.stubEnv('APP_URL', APP_URL);
}

function cookieValue(res: request.Response, name: string): string | undefined {
  const setCookies = (res.headers['set-cookie'] as unknown as string[] | undefined) || [];
  for (const c of setCookies) {
    if (c.startsWith(`${name}=`)) return c.slice(name.length + 1).split(';')[0];
  }
  return undefined;
}

function googleFetchStub(opts: {
  tokenOk?: boolean;
  tokenBody?: Record<string, unknown>;
  userinfoOk?: boolean;
  userinfoBody?: Record<string, unknown>;
}) {
  return stubFetch((url) => {
    if (url.href === 'https://oauth2.googleapis.com/token') {
      if (opts.tokenOk === false) {
        return new Response(
          JSON.stringify({ error: 'invalid_grant', error_description: 'Code was already redeemed.' }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      return new Response(
        JSON.stringify({ access_token: 'tok-abc-123', scope: 'openid email profile', ...opts.tokenBody }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }
    if (url.href === 'https://www.googleapis.com/oauth2/v2/userinfo') {
      if (opts.userinfoOk === false) return new Response('{"error": "invalid_token"}', { status: 500 });
      return new Response(
        JSON.stringify({
          email: 'founder@playbeat.digital',
          name: 'PlayBeat Founder',
          picture: 'https://pic.example/me.png',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return null;
  });
}

describe('routes/auth.ts — Google OAuth callback flow', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 60_000);

  it('/api/auth/url returns a consent URL and sets the state cookie', async () => {
    stubGoogleEnv();
    const res = await request(app).get('/api/auth/url');
    expect(res.status).toBe(200);
    const consentUrl = new URL(res.body.url);
    expect(consentUrl.origin).toBe('https://accounts.google.com');
    expect(consentUrl.pathname).toBe('/o/oauth2/v2/auth');
    expect(consentUrl.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(consentUrl.searchParams.get('redirect_uri')).toBe(`${APP_URL}/auth/callback`);
    expect(consentUrl.searchParams.get('response_type')).toBe('code');
    expect(consentUrl.searchParams.get('scope')).toBe('openid email profile');
    expect(consentUrl.searchParams.get('prompt')).toBe('consent');
    expect(consentUrl.searchParams.get('state')).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.redirectUri).toBe(`${APP_URL}/auth/callback`);
    expect(cookieValue(res, 'oauth_state_nonce')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('/api/auth/url honours scopeMode=gcp and the allowed callbackPath variants', async () => {
    stubGoogleEnv();
    const gcp = await request(app).get('/api/auth/url?scopeMode=gcp');
    expect(gcp.status).toBe(200);
    expect(gcp.body.scope).toBe(
      'openid email profile https://www.googleapis.com/auth/cloud-platform.read-only',
    );
    expect(new URL(gcp.body.url).searchParams.get('scope')).toContain('cloud-platform');

    const apiCb = await request(app).get('/api/auth/url?callbackPath=/api/callback');
    expect(apiCb.body.redirectUri).toBe(`${APP_URL}/api/callback`);

    const typoCb = await request(app).get('/api/auth/url?callbackPath=/api/callbacl');
    expect(typoCb.body.redirectUri).toBe(`${APP_URL}/api/callbacl`);

    // Unknown paths are rejected by the zod query schema (strict enum).
    const unknown = await request(app).get('/api/auth/url?callbackPath=/evil/callback');
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('Invalid request.');
    expect(unknown.body.issues.some((i: { path: string }) => i.path === 'callbackPath')).toBe(true);

    // Non-string scopeMode values are rejected by the zod query schema.
    const weirdScope = await request(app).get('/api/auth/url?scopeMode[]=gcp');
    expect(weirdScope.status).toBe(400);
    expect(weirdScope.body.error).toBe('Invalid request.');
    expect(weirdScope.body.issues.some((i: { path: string }) => i.path === 'scopeMode')).toBe(true);
  });

  it('/api/auth/status reports disconnected without a session cookie', async () => {
    stubGoogleEnv();
    const res = await request(app).get('/api/auth/status');
    expect(res.status).toBe(200);
    expect(res.body.connected).toBe(false);
    expect(res.body.configured).toBe(true);
    expect(res.body.user).toBeNull();
    expect(res.body.redirectUri).toBe(`${APP_URL}/auth/callback`);
    expect(res.body.alternateRedirectUris).toEqual([
      `${APP_URL}/auth/callback`,
      'https://playbeat.digital/api/callbacl',
    ]);
  });

  it('/auth/callback renders a 400 HTML error page for error params', async () => {
    stubGoogleEnv();
    const res = await request(app).get('/auth/callback?error=access_denied');
    expect(res.status).toBe(400);
    expect(res.type).toBe('text/html');
    expect(res.text).toContain('OAUTH_AUTH_ERROR');
    expect(res.text).toContain('access_denied');
  });

  it('/auth/callback rejects a mismatched state nonce', async () => {
    stubGoogleEnv();
    const urlRes = await request(app).get('/api/auth/url');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;

    const res = await request(app)
      .get('/auth/callback')
      .query({ code: 'abc', state })
      .set('Cookie', 'oauth_state_nonce=' + 'f'.repeat(64));
    expect(res.status).toBe(400);
    expect(res.text).toContain('OAUTH_AUTH_ERROR');
    expect(res.text).toContain('Invalid OAuth state');
  });

  it('/auth/callback rejects a valid state without a code', async () => {
    stubGoogleEnv();
    const urlRes = await request(app).get('/api/auth/url');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;
    const nonce = cookieValue(urlRes, 'oauth_state_nonce')!;

    const res = await request(app)
      .get('/auth/callback')
      .query({ state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(res.status).toBe(400);
    expect(res.text).toContain('Invalid OAuth state');
  });

  it('completes the full code exchange, sets the session cookie and reports status', async () => {
    stubGoogleEnv();
    const { calls } = googleFetchStub({});

    const urlRes = await request(app).get('/api/auth/url');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;
    const nonce = cookieValue(urlRes, 'oauth_state_nonce')!;

    const cbRes = await request(app)
      .get('/auth/callback')
      .query({ code: 'auth-code-xyz', state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(cbRes.status).toBe(200);
    expect(cbRes.type).toBe('text/html');
    expect(cbRes.text).toContain('OAUTH_AUTH_SUCCESS');

    const sessionId = cookieValue(cbRes, 'oauth_session');
    expect(sessionId).toMatch(/^[0-9a-f]{64}$/);

    // Token exchange body carried the app credentials and the authorization code.
    const tokenCall = calls.find((c) => c.url === 'https://oauth2.googleapis.com/token')!;
    expect(tokenCall).toBeTruthy();
    const tokenBody = new URLSearchParams(tokenCall.bodyText);
    expect(tokenBody.get('grant_type')).toBe('authorization_code');
    expect(tokenBody.get('client_id')).toBe(CLIENT_ID);
    expect(tokenBody.get('client_secret')).toBe(CLIENT_SECRET);
    expect(tokenBody.get('code')).toBe('auth-code-xyz');
    expect(tokenBody.get('redirect_uri')).toBe(`${APP_URL}/auth/callback`);

    // Userinfo was fetched with the exchanged access token.
    const profileCall = calls.find((c) => c.url === 'https://www.googleapis.com/oauth2/v2/userinfo')!;
    expect(profileCall.headers['Authorization']).toBe('Bearer tok-abc-123');

    const status = await request(app).get('/api/auth/status').set('Cookie', `oauth_session=${sessionId}`);
    expect(status.status).toBe(200);
    expect(status.body.connected).toBe(true);
    expect(status.body.user).toEqual({
      email: 'founder@playbeat.digital',
      name: 'PlayBeat Founder',
      picture: 'https://pic.example/me.png',
    });
    expect(status.body.grantedScopes).toEqual(['openid', 'email', 'profile']);
    expect(status.body.hasCloudScope).toBe(false);
  });

  it('exchanges on an alternate callback path, survives userinfo failure and exposes the GCP overview', async () => {
    stubGoogleEnv();
    const { calls } = googleFetchStub({
      tokenBody: { scope: 'openid email profile https://www.googleapis.com/auth/cloud-platform.read-only' },
      userinfoOk: false,
    });
    // Minimal stubs for the GCP overview calls made with the granted cloud scope.
    const originalHandler = vi.mocked(fetch).getMockImplementation();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: any) => {
        const url = new URL(String(input));
        if (url.host.endsWith('googleapis.com') === false && url.host !== 'storage.googleapis.com') {
          return originalHandler!(input, init);
        }
        if (url.host === 'serviceusage.googleapis.com') {
          return new Response(
            JSON.stringify({
              services: [
                {
                  name: 'projects/eternal-concept-516821-r3/services/playbeat.api',
                  state: 'ENABLED',
                  config: { title: 'PlayBeat API' },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.host === 'storage.googleapis.com') {
          return new Response(
            JSON.stringify({
              items: [{ id: 'assets-eu', name: 'assets-eu', location: 'EU', storageClass: 'STANDARD' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.host === 'bigquery.googleapis.com') {
          return new Response(
            JSON.stringify({
              datasets: [
                { id: 'analytics_eu', datasetReference: { datasetId: 'analytics_eu' }, location: 'EU' },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.host === 'logging.googleapis.com') {
          return new Response(
            JSON.stringify({
              entries: [
                {
                  timestamp: '2025-01-01T00:00:00Z',
                  severity: 'ALERT',
                  logName: 'projects/p/logs/audit',
                  textPayload: 'sign-in attempt',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return originalHandler!(input, init);
      }),
    );

    const urlRes = await request(app).get('/api/auth/url?callbackPath=/api/callback');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;
    const nonce = cookieValue(urlRes, 'oauth_state_nonce')!;

    const cbRes = await request(app)
      .get('/api/callback')
      .query({ code: 'cloud-code-1', state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(cbRes.status).toBe(200);
    expect(cbRes.text).toContain('OAUTH_AUTH_SUCCESS');
    const sessionId = cookieValue(cbRes, 'oauth_session')!;

    const tokenCall = calls.find((c) => c.url === 'https://oauth2.googleapis.com/token')!;
    expect(new URLSearchParams(tokenCall.bodyText).get('redirect_uri')).toBe(`${APP_URL}/api/callback`);

    const status = await request(app).get('/api/auth/status').set('Cookie', `oauth_session=${sessionId}`);
    expect(status.body.connected).toBe(true);
    expect(status.body.hasCloudScope).toBe(true);
    expect(status.body.user).toBeNull(); // userinfo endpoint failed

    const overview = await request(app).get('/api/gcp/overview').set('Cookie', `oauth_session=${sessionId}`);
    expect(overview.status).toBe(200);
    expect(overview.body.oauthConnected).toBe(true);
    expect(overview.body.hasCloudScope).toBe(true);
    expect(overview.body.enabledServices).toEqual([
      { name: 'playbeat.api', title: 'PlayBeat API', state: 'ENABLED' },
    ]);
    expect(overview.body.storageBuckets).toEqual([
      { id: 'assets-eu', name: 'assets-eu', location: 'EU', storageClass: 'STANDARD' },
    ]);
    expect(overview.body.bigQueryDatasets).toEqual([
      { id: 'analytics_eu', datasetId: 'analytics_eu', location: 'EU' },
    ]);
    expect(overview.body.recentLogs).toEqual([
      { timestamp: '2025-01-01T00:00:00Z', severity: 'ALERT', logName: 'audit', summary: 'sign-in attempt' },
    ]);
    expect(overview.body.errors).toEqual([]);

    // Without a session the overview degrades to the unconnected baseline.
    const anon = await request(app).get('/api/gcp/overview');
    expect(anon.status).toBe(200);
    expect(anon.body.oauthConnected).toBe(false);
    expect(anon.body.enabledServices).toEqual([]);
    expect(anon.body.projectId).toBe('eternal-concept-516821-r3');
  });

  it('/auth/callback maps token exchange failures to a 500 HTML error page', async () => {
    stubGoogleEnv();
    googleFetchStub({ tokenOk: false });

    const urlRes = await request(app).get('/api/auth/url');
    const state = new URL(urlRes.body.url).searchParams.get('state')!;
    const nonce = cookieValue(urlRes, 'oauth_state_nonce')!;

    const res = await request(app)
      .get('/auth/callback')
      .query({ code: 'expired-code', state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(res.status).toBe(500);
    expect(res.type).toBe('text/html');
    expect(res.text).toContain('OAUTH_AUTH_ERROR');
    expect(res.text).toContain('Token exchange failed');
  });

  it('/auth/callback fails with unconfigured Google secrets', async () => {
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    vi.stubEnv('APP_URL', APP_URL);

    // Mint a state directly (helpers are outside the route under test).
    const { state, nonce } = createOAuthState(`${APP_URL}/auth/callback`);
    const res = await request(app)
      .get('/auth/callback')
      .query({ code: 'any', state })
      .set('Cookie', `oauth_state_nonce=${nonce}`);
    expect(res.status).toBe(500);
    expect(res.text).toContain('Token exchange failed');
  });

  it('/api/auth/logout succeeds from the allowed APP_URL origin and clears the session', async () => {
    stubGoogleEnv();
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Origin', APP_URL)
      .set('Cookie', 'oauth_session=deadbeef');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const cleared = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('oauth_session='),
    );
    expect(cleared).toBeTruthy();
  });
});
