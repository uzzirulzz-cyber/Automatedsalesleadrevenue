import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CF_API_BASE, cfRequest, getCfEnv, maskId } from '../../../server/providers/cloudflare/client.ts';
import { d1Query, kvGetJson } from '../../../server/providers/cloudflare/d1.ts';
import {
  encodeRfc3986,
  parseXmlTags,
  r2SignedRequest,
  sha256Hex,
} from '../../../server/providers/cloudflare/r2sig.ts';
import {
  ACCOUNT,
  API_TOKEN,
  R2_ENDPOINT,
  R2_HOST,
  R2_KEY_ID,
  R2_LIST_XML,
  R2_SECRET,
  cfError,
  cfJson,
  hermeticAfterEach,
  hermeticBeforeEach,
  stubCfEnv,
  stubFetch,
  textResponse,
} from './testHelpers.ts';

beforeEach(hermeticBeforeEach);

afterEach(hermeticAfterEach);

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
