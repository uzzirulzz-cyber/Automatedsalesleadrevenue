import type { CloudflareEcosystemData, EcosystemState, LegacyReconcileResult } from '../../src/types.ts';
import { captureLead, dedupeKeyFor, normalizeEmail, recordOptOut } from './intake.ts';
import { buildLegacyRecovery } from './legacyRecovery.ts';
import { dayOf, flow } from './state.ts';
import { upsertRep } from './workflow.ts';

const SOURCE = 'Cloudflare D1 · playbeat-sales-agent';
const DESK_ID = 'legacy-sales-desk';
const validEmail = (value: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : '');
const validPhone = (value: string) => (/^\+\d{8,15}$/.test(value) ? value : '');
const companyKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Reconcile historical lead identity, not historical commercial commitments.
 * Import never grants consent, creates a quote, sends outreach or records a payment.
 * Existing operator edits and first-touch dates are preserved. A repeat run is a no-op
 * unless a missing contact or source opt-out has new evidence.
 */
export function reconcileLegacySalesLeads(
  state: EcosystemState,
  snapshot: CloudflareEcosystemData | null,
  now = new Date().toISOString(),
): LegacyReconcileResult {
  const result: LegacyReconcileResult = {
    status: 'unavailable',
    imported: 0,
    updated: 0,
    alreadyPresent: 0,
    duplicateCandidates: 0,
    skipped: 0,
  };
  if (!snapshot || buildLegacyRecovery(snapshot).status !== 'available') return result;
  result.status = 'reconciled';
  const candidates = snapshot.crm.leads
    .filter((lead) => lead.source?.endsWith('playbeat-sales-agent') && !lead.demo)
    .slice()
    .sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) || (a.externalId || '').localeCompare(b.externalId || ''),
    );

  for (const row of candidates) {
    if (!row.externalId || !/^PB-L-\d+$/i.test(row.externalId)) {
      result.skipped += 1;
      continue;
    }
    const email = validEmail(normalizeEmail(row.email));
    const existing = state.leads.find(
      (lead) => lead.externalId === row.externalId && lead.source === SOURCE && !lead.demo,
    );
    if (existing) {
      let changed = false;
      if (row.optOut && !existing.optOut) {
        recordOptOut(state, existing.id, 'Legacy source opt-out', 'Legacy reconciliation');
        changed = true;
      }
      if (!existing.email && email && !existing.optOut && existing.consent?.status !== 'denied') {
        existing.email = email;
        existing.lastActivityAt = now;
        changed = true;
      }
      if (changed) result.updated += 1;
      else result.alreadyPresent += 1;
      continue;
    }

    if (
      row.optOut ||
      ['Won', 'Lost'].includes(row.stage) ||
      !row.company.trim() ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.createdAt)
    ) {
      result.skipped += 1;
      continue;
    }
    const key = dedupeKeyFor({ company: row.company, website: row.website, email });
    if (
      state.leads.some(
        (lead) =>
          lead.dedupeKey === key ||
          (email && normalizeEmail(lead.email) === email) ||
          (companyKey(lead.company) && companyKey(lead.company) === companyKey(row.company)),
      )
    ) {
      result.duplicateCandidates += 1;
      continue;
    }

    // Bound work per cron invocation; remaining records stay eligible on the next run.
    if (result.imported >= 50) {
      result.skipped += 1;
      continue;
    }

    // Isolate a candidate until capture confirms it is genuinely new.
    const candidateState = structuredClone(state);
    let desk = flow(candidateState).reps.find((rep) => rep.id === DESK_ID);
    if (!desk) {
      const created = upsertRep(
        candidateState,
        { id: DESK_ID, name: 'PlayBeat Sales Desk', active: true },
        'Legacy reconciliation',
      );
      if (created.ok) desk = created.value;
    }
    const historicalFunnel = structuredClone(flow(candidateState).funnelEvents);
    const capture = captureLead(
      candidateState,
      {
        name: row.name,
        company: row.company,
        email,
        phone: validPhone(row.phone),
        country: row.country,
        industry: row.industry,
        website: row.website,
        notes: `Historical stage: ${row.stage}. Reconcile original quote and consent before any outreach.`,
        externalId: row.externalId,
        source: SOURCE,
        dealValue: Number.isFinite(row.dealValue) ? Math.max(0, row.dealValue) : 0,
        currency: 'USD',
        repId: desk?.active ? desk.id : undefined,
        demo: false,
      },
      'Legacy reconciliation',
    );
    if (!capture.ok || capture.outcome !== 'created') {
      result.duplicateCandidates += 1;
      continue;
    }
    capture.lead.createdAt = row.createdAt;
    capture.lead.stage = 'New';
    capture.lead.enriched = false;
    capture.lead.whatsappVerified = false;
    capture.deal.createdAt = `${row.createdAt}T00:00:00.000Z`;
    capture.deal.stage = 'prospecting';
    capture.deal.nextAction = {
      text:
        row.stage === 'Proposal'
          ? 'Reconcile historical proposal, contact and consent'
          : 'Verify contact and consent before follow-up',
      dueAt: dayOf(now),
    };
    // Historical rows are not newly acquired leads or new conversion events.
    candidateState.funnelEvents = historicalFunnel;
    Object.assign(state, candidateState);
    result.imported += 1;
  }
  return result;
}
