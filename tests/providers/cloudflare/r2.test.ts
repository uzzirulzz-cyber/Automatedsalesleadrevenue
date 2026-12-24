import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../../../server/providers/cloudflare/r2sig.ts';
import {
  createR2Bucket,
  listR2Objects,
  putR2Object,
} from '../../../server/providers/cloudflare/zonesDnsR2.ts';
import {
  ACCOUNT,
  R2_ENDPOINT,
  R2_HOST,
  R2_KEY_ID,
  R2_LIST_XML,
  R2_SECRET,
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
