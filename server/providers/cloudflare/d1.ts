import { CF_API_BASE, cfRequest, getCfEnv } from './client.ts';

/**
 * Cloudflare D1 (SQL over REST) and Workers KV read helpers.
 * Extracted verbatim from the former monolithic server/cloudflare.ts.
 */
export async function d1Query<T = Record<string, any>>(
  accountId: string,
  databaseUuid: string,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const res = await cfRequest<Array<{ results?: T[]; success?: boolean }>>(
    `/accounts/${accountId}/d1/database/${databaseUuid}/query`,
    {
      method: 'POST',
      body: params.length > 0 ? { sql, params } : { sql },
    },
  );
  return res.result?.[0]?.results || [];
}

export async function kvGetJson<T = any>(
  accountId: string,
  namespaceId: string,
  key: string,
): Promise<T | null> {
  const { apiToken } = getCfEnv();
  if (!apiToken) return null;
  try {
    const res = await fetch(
      `${CF_API_BASE}/accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(key)}`,
      {
        headers: { Authorization: `Bearer ${apiToken}` },
      },
    );
    if (!res.ok) return null;
    const text = await res.text();
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
