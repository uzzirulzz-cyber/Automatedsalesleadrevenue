import { describe, expect, it } from 'vitest';
import { buildLegacyRecovery, mayReadLegacyRecovery } from '../../server/salesflow/legacyRecovery.ts';
import {
  isSettledStorefrontOrder,
  isVerifiedAgentPayment,
} from '../../server/providers/cloudflare/mapping.ts';
import { makeEco, makeLead } from '../merge/helpers.ts';

describe('legacy sales recovery', () => {
  it('only exposes unattributed legacy records to the default PIN workspace owner', () => {
    const owner = { orgSlug: 'default', role: 'owner', via: 'workspace-session' };
    expect(mayReadLegacyRecovery(owner)).toBe(true);
    expect(mayReadLegacyRecovery({ ...owner, orgSlug: 'customer-a' })).toBe(false);
    expect(mayReadLegacyRecovery({ ...owner, role: 'rep' })).toBe(false);
    expect(mayReadLegacyRecovery({ ...owner, via: 'bearer' })).toBe(false);
  });

  it('does not present missing or partial data as a confirmed empty pipeline', () => {
    expect(buildLegacyRecovery(null).status).toBe('unavailable');
    expect(buildLegacyRecovery(makeEco()).status).toBe('unavailable');
    const eco = makeEco();
    eco.d1Databases[0].name = 'playbeat-sales-agent';
    eco.crm.salesAgentSnapshotComplete = false;
    expect(buildLegacyRecovery(eco).status).toBe('unavailable');
  });

  it('surfaces duplicates, missing contacts, open quotes and rejected payments without altering records', () => {
    const eco = makeEco();
    eco.d1Databases[0].name = 'playbeat-sales-agent';
    eco.crm.salesAgentSnapshotComplete = true;
    const lead = {
      ...makeLead(1, 'Cloudflare D1 · playbeat-sales-agent'),
      externalId: 'PB-L-1',
      email: 'No email on record',
      phone: 'Website / LinkedIn',
    };
    eco.crm.leads = [lead, { ...lead, id: 2, externalId: 'PB-L-2' }];
    eco.crm.outreach[0].status = 'draft';
    eco.crm.quotes = [
      {
        id: 'q1',
        leadId: 'PB-L-1',
        sku: 'test',
        price: 100.5,
        status: 'sent',
        reference: 'REF-1',
        createdAt: '2025-01-01',
        sentAt: null,
        source: 'legacy',
      },
      {
        id: 'q2',
        leadId: 'PB-L-2',
        sku: 'test',
        price: 50,
        status: 'sent',
        reference: 'REF-2',
        createdAt: '2025-01-02',
        sentAt: null,
        source: 'legacy',
      },
      {
        id: 'q3',
        leadId: 'PB-L-1',
        sku: 'test',
        price: 50,
        status: 'issued',
        reference: 'REF-3',
        createdAt: '2025-01-03',
        sentAt: null,
        source: 'legacy',
      },
    ];
    const before = structuredClone(eco);
    const result = buildLegacyRecovery(eco);
    expect(result).toMatchObject({
      status: 'available',
      leadCount: 2,
      missingContactCount: 2,
      duplicateCandidateCount: 1,
      draftsAwaitingReview: 1,
      openQuoteCount: 2,
      quotes: [
        { id: 'q2', paymentState: 'rejected' },
        { id: 'q3', paymentState: 'unclaimed' },
      ],
    });
    expect(eco).toEqual(before);
  });
});

describe('payment settlement truth', () => {
  it('requires terminal status and exact amount, and never counts UNPAID', () => {
    expect(isVerifiedAgentPayment('verified', 100, 100)).toBe(true);
    expect(isVerifiedAgentPayment('rejected', 1, 7900)).toBe(false);
    expect(isVerifiedAgentPayment('pending', 100, 100)).toBe(false);
    expect(isVerifiedAgentPayment('confirmed', 1, 7900)).toBe(false);
    expect(isVerifiedAgentPayment('paid', 0, 0)).toBe(false);
    expect(isSettledStorefrontOrder('paid')).toBe(true);
    expect(isSettledStorefrontOrder('UNPAID')).toBe(false);
    expect(isSettledStorefrontOrder('PENDING_VERIFICATION')).toBe(false);
  });
});
