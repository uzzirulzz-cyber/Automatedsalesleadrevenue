import type { CloudflareEcosystemData, LegacyRecoverySummary } from '../../src/types.ts';
import { isVerifiedAgentPayment } from '../providers/cloudflare/mapping.ts';

/** Legacy source has no organization ownership field. Never expose it to another tenant or a bearer. */
export function mayReadLegacyRecovery(principal: { orgSlug: string; role: string; via: string }): boolean {
  return (
    principal.orgSlug === 'default' && principal.role === 'owner' && principal.via === 'workspace-session'
  );
}

export function buildLegacyRecovery(eco: CloudflareEcosystemData | null): LegacyRecoverySummary {
  const empty: LegacyRecoverySummary = {
    status: 'unavailable',
    verifiedAt: eco?.verifiedAt || null,
    leadCount: 0,
    missingContactCount: 0,
    duplicateCandidateCount: 0,
    draftsAwaitingReview: 0,
    openQuoteCount: 0,
    quotes: [],
    leadsToReview: [],
  };
  if (
    !eco?.configured ||
    !eco.verifiedAt ||
    eco.error ||
    !eco.crm.salesAgentSnapshotComplete ||
    !eco.d1Databases.some((db) => db.name === 'playbeat-sales-agent')
  ) {
    return empty;
  }
  const leads = eco.crm.leads.filter((lead) => lead.source?.endsWith('playbeat-sales-agent') && !lead.demo);
  const byId = new Map(leads.map((lead) => [lead.externalId, lead]));
  const hasContact = (lead: (typeof leads)[number]) =>
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email || '') || /^\+\d{8,15}$/.test(lead.phone || '');
  const seen = new Set<string>();
  let duplicateCandidateCount = 0;
  for (const lead of leads) {
    const key = lead.company.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!key) continue;
    if (seen.has(key)) duplicateCandidateCount += 1;
    seen.add(key);
  }
  const drafts = eco.crm.outreach.filter((row) => row.status.toLowerCase() === 'draft');
  const payments = eco.wallets.payments;
  const openQuotes = eco.crm.quotes.filter(
    (quote) =>
      ['issued', 'sent'].includes(quote.status.toLowerCase()) &&
      !payments.some(
        (pay) =>
          pay.quoteId === quote.id &&
          isVerifiedAgentPayment(pay.status, pay.amountOnchain, pay.amountExpected),
      ),
  );
  const quotes = openQuotes
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(0, 50)
    .map((quote) => {
      const attempts = payments.filter((pay) => pay.quoteId === quote.id);
      const paymentState = attempts.some((pay) => pay.status.toLowerCase() === 'pending')
        ? ('pending' as const)
        : attempts.length > 0
          ? ('rejected' as const)
          : ('unclaimed' as const);
      return {
        id: quote.id,
        company: byId.get(quote.leadId)?.company || 'Legacy lead',
        reference: quote.reference,
        price: quote.price,
        createdAt: quote.createdAt,
        paymentState,
      };
    });
  const leadsToReview = leads
    .filter((lead) => lead.externalId && !['Won', 'Lost'].includes(lead.stage))
    .slice()
    .sort((a, b) => b.score - a.score)
    .slice(0, 50)
    .map((lead) => ({
      externalId: lead.externalId!,
      company: lead.company,
      score: lead.score,
      nextAction: !hasContact(lead)
        ? 'Verify contact details and consent'
        : 'Verify consent and reconcile before follow-up',
    }));

  // No records are imported, edited, sent, or marked as collected by this view.
  return {
    ...empty,
    status: 'available',
    leadCount: leads.length,
    missingContactCount: leads.filter((lead) => !hasContact(lead)).length,
    duplicateCandidateCount,
    draftsAwaitingReview: drafts.length,
    openQuoteCount: openQuotes.length,
    quotes,
    leadsToReview,
  };
}
