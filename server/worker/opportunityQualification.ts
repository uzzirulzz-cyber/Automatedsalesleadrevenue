import { getRelationalDb } from '../db/relational.ts';
import { getOrg } from '../tenant/identity.ts';
import { runOpportunityCycle } from '../salesflow/opportunityStore.ts';

/** Internal evidence-only screening on the existing hourly cron. No external calls,
 * credentials, submissions, CRM deal changes or payment mutations. Independent CAS
 * per queue record prevents duplicate screening with overlapping HTTP/cron runs.
 */
export async function runScheduledOpportunityQualification(env: CloudflareWorkerEnvironment): Promise<void> {
  if (env.OPPORTUNITY_QUALIFICATION_ENABLED !== 'true') return;
  try {
    if (!env.DB?.prepare) {
      console.warn('opportunity_qualification_unavailable: database binding missing');
      return;
    }
    const db = getRelationalDb(env);
    const org = await getOrg(db, 'default');
    // Explicitly opt in only the PlayBeat default tenant; other tenants are not swept.
    if (!org || org.slug !== 'default' || org.status !== 'active') {
      console.warn('opportunity_qualification_unavailable: default organization missing or inactive');
      return;
    }
    const lanes = await runOpportunityCycle(db, org.id, 10, 5);
    console.info('opportunity_qualification_completed', {
      screened: lanes.reduce((sum, lane) => sum + lane.screened, 0),
    });
  } catch {
    console.warn('opportunity_qualification_failed: inspect queue migration readiness');
  }
}
