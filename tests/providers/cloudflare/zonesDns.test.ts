import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { maskId } from '../../../server/providers/cloudflare/client.ts';
import {
  createCloudflareDnsRecord,
  deleteCloudflareDnsRecord,
  ensureCloudflareZone,
  getCloudflareOverview,
  purgeCloudflareCache,
} from '../../../server/providers/cloudflare/zonesDnsR2.ts';
import {
  ACCOUNT,
  R2_HOST,
  R2_LIST_XML,
  ZONE_ID,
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
