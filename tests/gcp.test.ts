// tests/gcp.test.ts — GCP config + overview tests, extracted verbatim from
// tests/metaGcp.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getGcpConfig, getGcpOverview, GCP_RESTRICTED_APIS } from '../server/gcp.ts';
import { sha256Prefix, stubUrlFetch } from './meta/helpers.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/* ------------------------------------------------------------------ */
/* getGcpConfig                                                        */
/* ------------------------------------------------------------------ */

describe('getGcpConfig', () => {
  it('returns the default project id and unconfigured oauth when env is empty', () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', '');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', '');
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    expect(getGcpConfig()).toEqual({
      projectId: 'eternal-concept-516821-r3',
      apiKey: '',
      clientId: '',
      clientSecret: '',
      oauthConfigured: false,
    });
  });

  it('trims env values and reports oauthConfigured', () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', '  proj-x  ');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', '  gcp-key  ');
    vi.stubEnv('GOOGLE_CLIENT_ID', '  cid  ');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '  secret  ');
    expect(getGcpConfig()).toEqual({
      projectId: 'proj-x',
      apiKey: 'gcp-key',
      clientId: 'cid',
      clientSecret: 'secret',
      oauthConfigured: true,
    });
  });

  it('reports oauthConfigured false when only the client id is set', () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_ID', 'cid');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    expect(getGcpConfig().oauthConfigured).toBe(false);
  });
});
/* ------------------------------------------------------------------ */
/* getGcpOverview                                                      */
/* ------------------------------------------------------------------ */

describe('getGcpOverview', () => {
  it('returns the catalog shape and exposes all restricted APIs', () => {
    expect(GCP_RESTRICTED_APIS.length).toBeGreaterThan(30);
    expect(GCP_RESTRICTED_APIS[0]).toEqual({
      serviceName: 'adsense.googleapis.com',
      label: 'AdSense Management API',
      category: 'AI, AdSense & Platform',
    });
  });

  it('returns a not-connected overview without fetching when there is no session', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', 'proj-1');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', 'gcp-key');
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const overview = await getGcpOverview(null);
    expect(overview).toMatchObject({
      projectId: 'proj-1',
      apiKeyConfigured: true,
      apiKeyHashPrefix: sha256Prefix('gcp-key'),
      oauthConfigured: false,
      oauthClientId: null,
      oauthConnected: false,
      hasCloudScope: false,
      configuredApisCount: GCP_RESTRICTED_APIS.length,
      enabledServices: [],
      storageBuckets: [],
      bigQueryDatasets: [],
      recentLogs: [],
      errors: [],
    });
    expect(overview.restrictedApisCatalog).toBe(GCP_RESTRICTED_APIS);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays disconnected when the session lacks a cloud scope', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const overview = await getGcpOverview({ accessToken: 'tok', grantedScopes: ['email', 'profile'] });
    expect(overview.oauthConnected).toBe(true);
    expect(overview.hasCloudScope).toBe(false);
    expect(overview.projectId).toBe('eternal-concept-516821-r3');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aggregates services, buckets, datasets and logs on a fully successful sweep', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', 'proj-1');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', 'gcp-key');
    vi.stubEnv('GOOGLE_CLIENT_ID', 'cid');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'secret');
    const fetchMock = stubUrlFetch({
      'serviceusage.googleapis.com': {
        payload: {
          services: [
            {
              name: 'projects/proj-1/services/bigquery.googleapis.com',
              state: 'ENABLED',
              config: { title: 'BigQuery API' },
            },
            { name: 'projects/proj-1/services/custom.googleapis.com', state: 'ENABLED' }, // no config → title = name
          ],
        },
      },
      'storage.googleapis.com/storage/v1/b': {
        payload: {
          items: [
            { name: 'bucket-a', location: 'US', storageClass: 'STANDARD' }, // no id → falls back to name
            { id: 'bucket-b-id', location: 'EU', storageClass: 'NEARLINE' }, // no name → ''
          ],
        },
      },
      'bigquery.googleapis.com': {
        payload: {
          datasets: [
            { id: 'ds-1', datasetReference: { datasetId: 'leads' }, location: 'EU' },
            { id: 'ds-2' }, // no reference → datasetId = id; no location → US
          ],
        },
      },
      'logging.googleapis.com': {
        payload: {
          entries: [
            {
              timestamp: '2025-01-01T00:00:00Z',
              severity: 'ERROR',
              logName: 'projects/proj-1/logs/stdout',
              textPayload: 'hello log',
            },
            {
              timestamp: '2025-01-02T00:00:00Z',
              protoPayload: { serviceName: 'service-x', methodName: 'method-y' },
            },
            { timestamp: '2025-01-03T00:00:00Z', jsonPayload: { a: 1 } },
            {}, // bare entry → severity DEFAULT, logName cloud-log, summary '{}'
          ],
        },
      },
    });

    const overview = await getGcpOverview({
      accessToken: 'tok',
      grantedScopes: ['https://www.googleapis.com/auth/cloud-platform'],
    });

    expect(overview.oauthConnected).toBe(true);
    expect(overview.hasCloudScope).toBe(true);
    expect(overview.oauthConfigured).toBe(true);
    expect(overview.oauthClientId).toBe('cid');
    expect(overview.errors).toEqual([]);

    expect(overview.enabledServices).toEqual([
      { name: 'bigquery.googleapis.com', title: 'BigQuery API', state: 'ENABLED' },
      {
        name: 'custom.googleapis.com',
        title: 'projects/proj-1/services/custom.googleapis.com',
        state: 'ENABLED',
      },
    ]);
    expect(overview.storageBuckets).toEqual([
      { id: 'bucket-a', name: 'bucket-a', location: 'US', storageClass: 'STANDARD' },
      { id: 'bucket-b-id', name: '', location: 'EU', storageClass: 'NEARLINE' },
    ]);
    expect(overview.bigQueryDatasets).toEqual([
      { id: 'ds-1', datasetId: 'leads', location: 'EU' },
      { id: 'ds-2', datasetId: 'ds-2', location: 'US' },
    ]);
    expect(overview.recentLogs).toEqual([
      { timestamp: '2025-01-01T00:00:00Z', severity: 'ERROR', logName: 'stdout', summary: 'hello log' },
      {
        timestamp: '2025-01-02T00:00:00Z',
        severity: 'DEFAULT',
        logName: 'cloud-log',
        summary: 'service-x · method-y',
      },
      { timestamp: '2025-01-03T00:00:00Z', severity: 'DEFAULT', logName: 'cloud-log', summary: '{"a":1}' },
      { timestamp: '', severity: 'DEFAULT', logName: 'cloud-log', summary: '{}' },
    ]);

    // Request shaping: Bearer header, user project, API key and the POST logging body.
    const serviceCall = fetchMock.mock.calls.find(([u]) => String(u).includes('serviceusage'))!;
    expect(String(serviceCall[0])).toContain(
      'https://serviceusage.googleapis.com/v1/projects/proj-1/services',
    );
    expect(new URL(String(serviceCall[0])).searchParams.get('key')).toBe('gcp-key');
    expect((serviceCall[1] as any).headers).toMatchObject({
      Accept: 'application/json',
      Authorization: 'Bearer tok',
      'X-Goog-User-Project': 'proj-1',
    });
    expect((serviceCall[1] as any).headers['Content-Type']).toBeUndefined(); // GET → no body header

    const logsCall = fetchMock.mock.calls.find(
      ([u]) => String(u).includes('entries%3Alist') || String(u).includes('logging.googleapis.com'),
    )!;
    expect((logsCall[1] as any).method).toBe('POST');
    expect((logsCall[1] as any).headers['Content-Type']).toBe('application/json');
    expect(JSON.parse((logsCall[1] as any).body)).toEqual({
      resourceNames: ['projects/proj-1'],
      orderBy: 'timestamp desc',
      pageSize: 12,
    });
  });

  it('recognizes bigquery scopes and collects per-endpoint errors, including unreadable JSON', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', 'proj-1');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', '');
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    stubUrlFetch({
      'serviceusage.googleapis.com': { payload: {} }, // ok but no services → stays empty, no error
      'storage.googleapis.com/storage/v1/b': {
        ok: false,
        status: 403,
        payload: { error: { message: 'no buckets' } },
      },
      'bigquery.googleapis.com': { ok: false, status: 500, badJson: true }, // JSON fails → HTTP status message
      'logging.googleapis.com': {
        ok: false,
        status: 403,
        payload: { error: { message: 'logs denied' } },
      },
    });

    const overview = await getGcpOverview({
      accessToken: 'tok',
      grantedScopes: ['https://www.googleapis.com/auth/bigquery'], // scope check includes 'bigquery'
    });

    expect(overview.hasCloudScope).toBe(true);
    expect(overview.apiKeyConfigured).toBe(false);
    expect(overview.apiKeyHashPrefix).toBeNull();
    expect(overview.enabledServices).toEqual([]);
    expect(overview.errors).toEqual([
      'Cloud Storage: no buckets',
      'BigQuery: Google Cloud request failed (500)',
      'Cloud Logging: logs denied',
    ]);
  });

  it('collects the Service Usage error when the services sweep fails', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT_ID', 'proj-1');
    stubUrlFetch({
      'serviceusage.googleapis.com': {
        ok: false,
        status: 403,
        payload: { error: { message: 'services denied' } },
      },
    });

    const overview = await getGcpOverview({
      accessToken: 'tok',
      grantedScopes: ['https://www.googleapis.com/auth/logging'], // scope check includes 'logging'
    });
    expect(overview.enabledServices).toEqual([]);
    expect(overview.errors).toEqual(['Service Usage: services denied']);
  });
});
