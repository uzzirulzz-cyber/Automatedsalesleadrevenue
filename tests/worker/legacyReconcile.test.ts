import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({
  getOrg: vi.fn(),
  snapshot: vi.fn(),
  fetch: vi.fn(),
  reconcile: vi.fn(),
  save: vi.fn(),
  db: vi.fn(),
}));
vi.mock('../../server/cloudflare.ts', () => ({ getCloudflareEcosystemData: h.fetch }));
vi.mock('../../server/db/relational.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/db/relational.ts')>()),
  getRelationalDb: h.db,
}));
vi.mock('../../server/tenant/identity.ts', () => ({ getOrg: h.getOrg }));
vi.mock('../../server/tenant/store.ts', () => ({
  loadTenantStateSnapshot: h.snapshot,
  saveTenantStateIfVersion: h.save,
}));
vi.mock('../../server/salesflow/legacyImport.ts', () => ({ reconcileLegacySalesLeads: h.reconcile }));
import { runLegacyReconciliation } from '../../server/worker/legacyReconcile.ts';

describe('durable legacy reconciliation cron', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.getOrg.mockResolvedValue({ id: 'default-org', slug: 'default' });
    h.snapshot.mockResolvedValue({ state: {}, version: 3 });
    h.fetch.mockResolvedValue({});
  });

  it('does nothing before the staging gate is enabled', async () => {
    await runLegacyReconciliation({ LEGACY_RECONCILIATION_ENABLED: 'false' } as never);
    expect(h.db).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('persists only changed, complete reconciliations using version compare and swap', async () => {
    h.reconcile.mockReturnValue({ status: 'reconciled', imported: 1, updated: 0, duplicateCandidates: 0 });
    h.save.mockResolvedValue(true);
    await runLegacyReconciliation({ LEGACY_RECONCILIATION_ENABLED: 'true' } as never);
    expect(h.save).toHaveBeenCalledWith(undefined, 'default-org', {}, 3);
  });

  it('never writes a partial source snapshot or an unchanged reconciliation', async () => {
    h.reconcile.mockReturnValue({ status: 'unavailable', imported: 0, updated: 0 });
    await runLegacyReconciliation({ LEGACY_RECONCILIATION_ENABLED: 'true' } as never);
    h.reconcile.mockReturnValue({ status: 'reconciled', imported: 0, updated: 0 });
    await runLegacyReconciliation({ LEGACY_RECONCILIATION_ENABLED: 'true' } as never);
    expect(h.save).not.toHaveBeenCalled();
  });
  it('emits a sanitized success heartbeat even with nothing new to persist', async () => {
    h.reconcile.mockReturnValue({ status: 'reconciled', imported: 0, updated: 0, duplicateCandidates: 5 });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await runLegacyReconciliation({ LEGACY_RECONCILIATION_ENABLED: 'true' } as never);
      expect(info).toHaveBeenCalledWith('legacy_reconciliation_completed', {
        imported: 0,
        updated: 0,
        duplicates: 5,
      });
      expect(h.save).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
    }
  });
});
