import type {
  CloudflareDnsRecord,
  CloudflareOverview,
  CloudflareR2Bucket,
  CloudflareR2Object,
  CloudflareZoneSummary,
} from '../../../src/types.ts';
import { SAFE_ID_RE, cfRequest, getCfEnv, maskId } from './client.ts';
import { SAFE_BUCKET_RE, parseXmlTags, r2SignedRequest } from './r2sig.ts';

/**
 * Zone, DNS and cache operations against the Cloudflare REST API.
 * Extracted verbatim from the former monolithic server/cloudflare.ts.
 */
const ALLOWED_DNS_TYPES = new Set(['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS']);

export async function getCloudflareOverview(requestedDomain?: string): Promise<CloudflareOverview> {
  const env = getCfEnv();
  const domain = (requestedDomain || env.domain || 'playbeat.digital').trim().toLowerCase();

  const overview: CloudflareOverview = {
    apiConfigured: env.apiConfigured,
    r2Configured: env.r2Configured,
    tokenVerified: false,
    accountIdMasked: maskId(env.accountId),
    domain,
    r2EndpointHost: env.r2Endpoint ? new URL(env.r2Endpoint).host : '',
    activeBucket: env.r2Bucket,
    zone: null,
    dnsRecords: [],
    r2Buckets: [],
    r2Objects: [],
    sslMode: 'full',
  };

  if (env.apiConfigured) {
    try {
      const verify = await cfRequest<{ status?: string }>(`/accounts/${env.accountId}/tokens/verify`);
      overview.tokenVerified = verify.result?.status === 'active';
    } catch (err: any) {
      overview.error = err?.message || 'Cloudflare token verification failed.';
    }

    try {
      const zonesRes = await cfRequest<
        Array<{
          id: string;
          name: string;
          status: string;
          name_servers?: string[];
          plan?: { name?: string };
          paused?: boolean;
        }>
      >(`/zones?name=${encodeURIComponent(domain)}`);

      const z = zonesRes.result?.[0];
      if (z) {
        const zoneSummary: CloudflareZoneSummary = {
          id: z.id,
          name: z.name,
          status: z.status,
          nameServers: z.name_servers || [],
          planName: z.plan?.name || 'Cloudflare Edge',
          paused: Boolean(z.paused),
        };
        overview.zone = zoneSummary;

        const [dnsRes, sslRes] = await Promise.allSettled([
          cfRequest<
            Array<{
              id: string;
              type: string;
              name: string;
              content: string;
              proxied?: boolean;
              ttl?: number;
            }>
          >(`/zones/${z.id}/dns_records?per_page=50`),
          cfRequest<{ value?: string }>(`/zones/${z.id}/settings/ssl`),
        ]);

        if (dnsRes.status === 'fulfilled' && dnsRes.value.result) {
          overview.dnsRecords = dnsRes.value.result.map((r): CloudflareDnsRecord => ({
            id: r.id,
            type: r.type,
            name: r.name,
            content: r.content,
            proxied: Boolean(r.proxied),
            ttl: r.ttl || 1,
          }));
        }
        if (sslRes.status === 'fulfilled' && sslRes.value.result?.value) {
          overview.sslMode = sslRes.value.result.value;
        }
      }
    } catch (err: any) {
      overview.error = overview.error || err?.message || 'Unable to fetch Cloudflare zone.';
    }

    try {
      const r2List = await cfRequest<{ buckets?: Array<{ name: string; creation_date?: string }> }>(
        `/accounts/${env.accountId}/r2/buckets`,
      );
      if (Array.isArray(r2List.result?.buckets)) {
        overview.r2Buckets = r2List.result.buckets.map((b): CloudflareR2Bucket => ({
          name: b.name,
          creationDate: b.creation_date || '',
        }));
        if (
          overview.r2Buckets.length > 0 &&
          !overview.r2Buckets.some((b) => b.name === overview.activeBucket)
        ) {
          overview.activeBucket = overview.r2Buckets[0].name;
        }
      }
    } catch {
      // Fallback gracefully if token lacks account R2 list permission
    }
  }

  if (env.r2Configured && overview.activeBucket) {
    try {
      overview.r2Objects = await listR2Objects(overview.activeBucket);
    } catch {
      // Bucket may not exist yet on first run
    }
  }

  return overview;
}

export async function ensureCloudflareZone(domainInput?: string): Promise<CloudflareZoneSummary> {
  const env = getCfEnv();
  if (!env.apiConfigured) {
    throw new Error(
      'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be configured in Settings > Secrets.',
    );
  }
  const domain = (domainInput || env.domain || 'playbeat.digital').trim().toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    throw new Error('Enter a valid root domain name (e.g., playbeat.digital).');
  }

  const existing = await cfRequest<
    Array<{
      id: string;
      name: string;
      status: string;
      name_servers?: string[];
      plan?: { name?: string };
      paused?: boolean;
    }>
  >(`/zones?name=${encodeURIComponent(domain)}`);

  if (existing.result?.[0]) {
    const z = existing.result[0];
    return {
      id: z.id,
      name: z.name,
      status: z.status,
      nameServers: z.name_servers || [],
      planName: z.plan?.name || 'Cloudflare Edge',
      paused: Boolean(z.paused),
    };
  }

  const created = await cfRequest<{
    id: string;
    name: string;
    status: string;
    name_servers?: string[];
    plan?: { name?: string };
    paused?: boolean;
  }>('/zones', {
    method: 'POST',
    body: {
      name: domain,
      account: { id: env.accountId },
      type: 'full',
      jump_start: true,
    },
  });

  const z = created.result!;
  return {
    id: z.id,
    name: z.name,
    status: z.status,
    nameServers: z.name_servers || [],
    planName: z.plan?.name || 'Cloudflare Edge',
    paused: Boolean(z.paused),
  };
}

export async function createCloudflareDnsRecord(
  zoneId: string,
  payload: { type: string; name: string; content: string; proxied?: boolean; ttl?: number },
): Promise<CloudflareDnsRecord> {
  if (!SAFE_ID_RE.test(zoneId)) {
    throw new Error('Invalid Cloudflare zone ID.');
  }
  const type = String(payload.type || 'A').toUpperCase();
  if (!ALLOWED_DNS_TYPES.has(type)) {
    throw new Error('Unsupported DNS record type.');
  }
  const name = String(payload.name || '').trim();
  const content = String(payload.content || '').trim();
  if (!name || !content) {
    throw new Error('DNS record name and target content are required.');
  }

  const res = await cfRequest<{
    id: string;
    type: string;
    name: string;
    content: string;
    proxied?: boolean;
    ttl?: number;
  }>(`/zones/${zoneId}/dns_records`, {
    method: 'POST',
    body: {
      type,
      name,
      content,
      proxied: type === 'TXT' || type === 'MX' || type === 'NS' ? false : Boolean(payload.proxied),
      ttl: Number(payload.ttl) || 1,
    },
  });

  const r = res.result!;
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    content: r.content,
    proxied: Boolean(r.proxied),
    ttl: r.ttl || 1,
  };
}

export async function deleteCloudflareDnsRecord(zoneId: string, recordId: string): Promise<void> {
  if (!SAFE_ID_RE.test(zoneId) || !SAFE_ID_RE.test(recordId)) {
    throw new Error('Invalid zone or record identifier.');
  }
  await cfRequest(`/zones/${zoneId}/dns_records/${recordId}`, { method: 'DELETE' });
}

export async function purgeCloudflareCache(zoneId: string): Promise<void> {
  if (!SAFE_ID_RE.test(zoneId)) {
    throw new Error('Invalid Cloudflare zone ID.');
  }
  await cfRequest(`/zones/${zoneId}/purge_cache`, {
    method: 'POST',
    body: { purge_everything: true },
  });
}

export async function createR2Bucket(bucketName: string): Promise<void> {
  const clean = bucketName.trim().toLowerCase();
  if (!SAFE_BUCKET_RE.test(clean)) {
    throw new Error('Bucket name must be 3-63 lowercase letters, digits, or hyphens.');
  }
  const env = getCfEnv();
  if (env.apiConfigured) {
    await cfRequest(`/accounts/${env.accountId}/r2/buckets`, {
      method: 'POST',
      body: { name: clean },
    });
    return;
  }
  const res = await r2SignedRequest({ method: 'PUT', bucket: clean });
  if (!res.ok) {
    throw new Error(`Unable to create R2 bucket (${res.status}).`);
  }
}

export async function listR2Objects(bucketName: string): Promise<CloudflareR2Object[]> {
  const clean = bucketName.trim().toLowerCase();
  if (!SAFE_BUCKET_RE.test(clean)) {
    throw new Error('Invalid R2 bucket name.');
  }
  const res = await r2SignedRequest({
    method: 'GET',
    bucket: clean,
    query: { 'list-type': '2', 'max-keys': '50' },
  });
  if (!res.ok) {
    throw new Error(`R2 list failed (${res.status})`);
  }
  const contents = parseXmlTags(res.text, 'Contents');
  return contents.map((block) => ({
    key: parseXmlTags(block, 'Key')[0] || 'unknown',
    size: Number(parseXmlTags(block, 'Size')[0] || 0),
    lastModified: parseXmlTags(block, 'LastModified')[0] || '',
  }));
}

export async function putR2Object(
  bucketName: string,
  key: string,
  body: string,
  contentType = 'application/json',
): Promise<void> {
  const cleanBucket = bucketName.trim().toLowerCase();
  const cleanKey = key.trim().replace(/^\/+/, '');
  if (!SAFE_BUCKET_RE.test(cleanBucket)) {
    throw new Error('Invalid R2 bucket name.');
  }
  if (!cleanKey || cleanKey.includes('..') || !/^[a-zA-Z0-9/_\-.]{1,200}$/.test(cleanKey)) {
    throw new Error('Invalid R2 object key.');
  }
  const res = await r2SignedRequest({
    method: 'PUT',
    bucket: cleanBucket,
    key: cleanKey,
    body,
    contentType,
  });
  if (!res.ok) {
    throw new Error(`R2 upload failed (${res.status}). Ensure bucket "${cleanBucket}" exists.`);
  }
}
