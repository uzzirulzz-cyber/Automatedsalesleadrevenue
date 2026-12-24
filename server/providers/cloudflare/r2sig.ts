import crypto from 'node:crypto';
import { getCfEnv } from './client.ts';

/**
 * R2 S3-compatible SigV4 request signing and minimal XML parsing.
 * Extracted verbatim from the former monolithic server/cloudflare.ts.
 */
export const SAFE_BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

export function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export async function r2SignedRequest(params: {
  method: 'GET' | 'PUT' | 'DELETE';
  bucket?: string;
  key?: string;
  query?: Record<string, string>;
  body?: string;
  contentType?: string;
}): Promise<{ ok: boolean; status: number; text: string }> {
  const { r2AccessKeyId, r2SecretAccessKey, r2Endpoint } = getCfEnv();
  if (!r2AccessKeyId || !r2SecretAccessKey || !r2Endpoint) {
    throw new Error('Cloudflare R2 S3 credentials are not configured in Settings > Secrets.');
  }

  const baseUrl = new URL(r2Endpoint);
  const cleanBucket = params.bucket ? params.bucket.replace(/^\/+|\/+$/g, '') : '';
  const cleanKey = params.key ? params.key.replace(/^\/+/, '') : '';

  const pathParts = [cleanBucket, ...cleanKey.split('/').filter(Boolean)].filter(Boolean);
  const canonicalUri = `/${pathParts.map(encodeRfc3986).join('/')}`;

  const queryEntries = Object.entries(params.query || {}).sort(([a], [b]) => a.localeCompare(b));
  const canonicalQuery = queryEntries.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join('&');

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payload = params.body ?? '';
  const payloadHash = sha256Hex(payload);
  const region = 'auto';
  const service = 's3';

  const headerMap: Record<string, string> = {
    host: baseUrl.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.contentType) {
    headerMap['content-type'] = params.contentType;
  }

  const sortedHeaderKeys = Object.keys(headerMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headerMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmacSha256(`AWS4${r2SecretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${r2AccessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const targetUrl = `${baseUrl.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
  const res = await fetch(targetUrl, {
    method: params.method,
    headers: {
      ...headerMap,
      Authorization: authorization,
    },
    ...(params.method === 'PUT' ? { body: payload } : {}),
  });

  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

export function parseXmlTags(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g');
  const matches: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    matches.push(m[1]);
  }
  return matches;
}
