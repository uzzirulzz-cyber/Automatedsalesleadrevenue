/**
 * Shared Cloudflare REST API client: environment resolution, credential
 * masking and the authenticated request helper. Extracted verbatim from the
 * former monolithic server/cloudflare.ts.
 */
export const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
export const SAFE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

export function getCfEnv() {
  const apiToken = (process.env['CLOUDFLARE_API_TOKEN'] || '').trim();
  const accountId = (process.env['CLOUDFLARE_ACCOUNT_ID'] || '').trim();
  const domain = (process.env['CLOUDFLARE_ZONE_DOMAIN'] || 'playbeat.digital').trim();
  const r2AccessKeyId = (process.env['CLOUDFLARE_R2_ACCESS_KEY_ID'] || '').trim();
  const r2SecretAccessKey = (process.env['CLOUDFLARE_R2_SECRET_ACCESS_KEY'] || '').trim();
  const r2Endpoint = (process.env['CLOUDFLARE_R2_ENDPOINT'] || '').trim().replace(/\/+$/, '');
  const r2Bucket = (process.env['CLOUDFLARE_R2_BUCKET'] || 'playbeat-digital-assets').trim();

  return {
    apiToken,
    accountId,
    domain,
    r2AccessKeyId,
    r2SecretAccessKey,
    r2Endpoint,
    r2Bucket,
    apiConfigured: Boolean(apiToken && accountId),
    r2Configured: Boolean(r2AccessKeyId && r2SecretAccessKey && r2Endpoint),
  };
}

export function maskId(id: string): string {
  if (!id) return 'Not configured';
  if (id.length <= 8) return '****';
  return `${id.slice(0, 4)}••••${id.slice(-4)}`;
}

export async function cfRequest<T>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<{ success: boolean; result?: T; errors?: Array<{ message: string }> }> {
  const { apiToken } = getCfEnv();
  if (!apiToken) {
    throw new Error('CLOUDFLARE_API_TOKEN is not configured in Settings > Secrets.');
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000);

  try {
    const res = await fetch(`${CF_API_BASE}${path}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: controller.signal,
    });

    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      result?: T;
      errors?: Array<{ message: string }>;
    };

    if (!res.ok || json.success === false) {
      const errMsg = json.errors?.[0]?.message || `Cloudflare API error (${res.status})`;
      throw new Error(errMsg);
    }

    return { success: true, result: json.result };
  } catch (err: any) {
    if (err?.name === 'AbortError' || err?.message === 'The operation was aborted.') {
      throw new Error(
        'Cloudflare API request timed out (10s). Check CLOUDFLARE_API_TOKEN and connectivity.',
        { cause: err },
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}
