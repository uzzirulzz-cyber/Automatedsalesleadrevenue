import { describe, expect, it, vi } from 'vitest';
import { D1, HOURLY, WORKER, verifyCrmRelease } from '../../scripts/crm-release-guard.mjs';
const version = '11111111-2222-3333-4444-555555555555';

function fixture(options: { schedules?: string[]; logs?: boolean; d1?: string; enabled?: boolean } = {}) {
  let schedules = options.schedules || [];
  let logs = options.logs || false;
  const api = vi.fn(async (method: string, path: string, body?: any) => {
    if (path.endsWith('/deployments'))
      return { deployments: [{ versions: [{ version_id: version, percentage: 100 }] }] };
    if (path.includes('/versions/'))
      return {
        resources: {
          bindings: [
            { name: 'DB', type: 'd1', id: options.d1 || D1 },
            { name: 'PLAYBEAT_PIN', type: 'secret_text' },
            { name: 'ADMIN_TOKEN', type: 'secret_text' },
            {
              name: 'LEGACY_RECONCILIATION_ENABLED',
              type: 'plain_text',
              text: options.enabled === false ? 'false' : 'true',
            },
          ],
        },
      };
    if (path.endsWith('/schedules')) {
      if (method === 'PUT') schedules = body.map((x: any) => x.cron);
      return { schedules: schedules.map((cron) => ({ cron })) };
    }
    if (path.endsWith('/workers/' + WORKER)) {
      if (method === 'PATCH') logs = body.observability.logs.enabled;
      return { name: WORKER, observability: { enabled: logs, logs: { enabled: logs, persist: true } } };
    }
    throw Error('Unexpected request');
  });
  return api;
}

describe('CRM production release guard', () => {
  it('read-only verification finds missing cron and logs without mutation', async () => {
    const api = fixture();
    expect(await verifyCrmRelease(api)).toEqual({
      version,
      scheduleVerified: false,
      consoleLogsVerified: false,
    });
    expect(api.mock.calls.every(([m]) => m === 'GET')).toBe(true);
  });
  it('restores missing schedule only after matching version, D1 and logs and verifies it on GET', async () => {
    const api = fixture();
    expect(await verifyCrmRelease(api, { apply: true, expectedVersion: version })).toEqual({
      version,
      scheduleVerified: true,
      consoleLogsVerified: true,
    });
    expect(api.mock.calls.filter(([m]) => m === 'PUT')).toHaveLength(1);
    expect(api.mock.calls.find(([m]) => m === 'PUT')?.[2]).toEqual([{ cron: HOURLY }]);
  });
  it('refuses to overwrite existing unexpected schedules, wrong D1, a disabled flag or unknown version', async () => {
    for (const opts of [{ schedules: ['*/5 * * * *'] }, { d1: 'wrong' }, { enabled: false }]) {
      const api = fixture(opts);
      await expect(verifyCrmRelease(api, { apply: true, expectedVersion: version })).rejects.toThrow();
      expect(api.mock.calls.every(([m]) => m === 'GET')).toBe(true);
    }
    await expect(verifyCrmRelease(fixture(), { apply: true, expectedVersion: 'other' })).rejects.toThrow();
  });
  it('does not recreate already verified config', async () => {
    const api = fixture({ schedules: [HOURLY], logs: true });
    expect(await verifyCrmRelease(api, { apply: true, expectedVersion: version })).toMatchObject({
      scheduleVerified: true,
      consoleLogsVerified: true,
    });
    expect(api.mock.calls.every(([m]) => m === 'GET')).toBe(true);
  });
});
