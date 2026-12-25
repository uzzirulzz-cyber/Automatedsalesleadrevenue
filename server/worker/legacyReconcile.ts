import { getCloudflareEcosystemData } from '../cloudflare.ts';
import { getRelationalDb } from '../db/relational.ts';
import { getOrg } from '../tenant/identity.ts';
import { loadTenantStateSnapshot, saveTenantStateIfVersion } from '../tenant/store.ts';
import { reconcileLegacySalesLeads } from '../salesflow/legacyImport.ts';

/** Durable Worker cron: no in-memory timers, outbound messages or payment mutations. */
export async function runLegacyReconciliation(env: CloudflareWorkerEnvironment): Promise<void> {
  if (env.LEGACY_RECONCILIATION_ENABLED !== 'true') return;
  try {
    const db = getRelationalDb(env);
    const org = await getOrg(db, 'default');
    if (!org || org.slug !== 'default') {
      console.warn('legacy_reconciliation_unavailable: default organization missing');
      return;
    }
    const source = await getCloudflareEcosystemData();
    const snapshot = await loadTenantStateSnapshot(db, org.id);
    const result = reconcileLegacySalesLeads(snapshot.state, source);
    if (result.status !== 'reconciled') {
      console.warn('legacy_reconciliation_unavailable: source snapshot incomplete');
      return;
    }
    if (result.imported + result.updated === 0) {
      console.info('legacy_reconciliation_completed', {
        imported: 0,
        updated: 0,
        duplicates: result.duplicateCandidates || 0,
      });
      return;
    }
    if (!(await saveTenantStateIfVersion(db, org.id, snapshot.state, snapshot.version))) {
      console.warn('legacy_reconciliation_conflict: retry on next scheduled run');
      return;
    }
    console.info('legacy_reconciliation_completed', {
      imported: result.imported,
      updated: result.updated,
      duplicates: result.duplicateCandidates,
    });
  } catch {
    // Do not expose provider messages, credentials or customer data in Worker logs.
    console.warn('legacy_reconciliation_failed: inspect provider and database readiness');
  }
}
