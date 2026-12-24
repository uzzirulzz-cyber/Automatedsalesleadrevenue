// tests/salesflow/helpers.ts — shared fixtures for the lead-to-revenue workflow tests.
// All identities use the reserved .example TLD and are synthetic by construction.

import { createDefaultState } from '../../server/db.ts';
import {
  captureLead,
  createQuote,
  approveQuote,
  sendQuote,
  recordPayment,
  upsertRep,
} from '../../server/salesflow/index.ts';
import type { EcosystemState } from '../../src/types.ts';

export const freshState = (): EcosystemState => createDefaultState();

export interface SeedOptions {
  company?: string;
  email?: string;
  source?: string;
  consentStatus?: 'granted' | 'denied' | 'unknown';
  demo?: boolean;
  currency?: string;
  dealValue?: number;
  notes?: string;
  phone?: string;
  website?: string;
  industry?: string;
  utm?: Record<string, string>;
}

export function seedLead(state: EcosystemState, options: SeedOptions = {}) {
  const company = options.company || 'Acme Logistics';
  const result = captureLead(
    state,
    {
      name: 'Rina Putra',
      company,
      email: options.email || `rina@${company.toLowerCase().replace(/[^a-z0-9]+/g, '')}.example`,
      phone: options.phone ?? '+6281234567890',
      country: 'Indonesia',
      industry: options.industry || 'Logistics',
      website: options.website ?? `https://${company.toLowerCase().replace(/[^a-z0-9]+/g, '')}.example`,
      notes: options.notes ?? 'Runs a 40-vehicle fleet and quoted a dispatch rebuild in a form submission.',
      source: options.source || 'referral',
      utm: (options.utm ?? { source: 'referral', medium: 'partner', campaign: 'q1-push' }) as never,
      consent:
        options.consentStatus === 'unknown'
          ? undefined
          : {
              status: options.consentStatus || 'granted',
              at: '2026-01-05T08:00:00.000Z',
              evidence: 'demo-form-consent',
            },
      dealValue: options.dealValue ?? 4000,
      currency: options.currency || 'USD',
      demo: options.demo ?? false,
    },
    'Test Operator',
  );
  if (!result.ok) throw new Error(`seedLead failed: ${result.error}`);
  return result;
}

export function seedRep(state: EcosystemState, id = 'rep-1', name = 'Dewi Sales') {
  const result = upsertRep(state, { id, name, email: `${id}@example.test`, region: 'APAC' }, 'Test Operator');
  if (!result.ok) throw new Error(`seedRep failed: ${result.error}`);
  return result.value;
}

/** Drives the quote rail to a sent state (draft → approval → send). */
export function sentQuote(
  state: EcosystemState,
  dealId: number,
  options: {
    currency?: string;
    total?: number;
    discountPct?: number;
    dueAt?: string;
    validUntil?: string;
  } = {},
) {
  const unitPrice = options.total ?? 3600;
  const created = createQuote(
    state,
    {
      dealId,
      currency: options.currency,
      discountPct: options.discountPct ?? 0,
      items: [{ label: 'Dispatch rebuild phase 1', qty: 1, unitPrice }],
      validUntil: options.validUntil ?? '2099-01-31',
      dueAt: options.dueAt ?? '2099-01-20',
    },
    'Test Rep',
  );
  if (!created.ok) throw new Error(`createQuote failed: ${created.error}`);
  const approved = approveQuote(state, created.quote.id, {
    approvalRef: 'APPROVAL-001',
    approvedBy: 'Owner',
  });
  if (!approved.ok) throw new Error(`approveQuote failed: ${approved.error}`);
  const sent = sendQuote(state, created.quote.id, 'Test Rep');
  if (!sent.ok) throw new Error(`sendQuote failed: ${sent.error}`);
  return sent.quote;
}

export function confirmPayment(
  state: EcosystemState,
  dealId: number,
  quoteId: number,
  options: { amount?: number; currency?: string; externalId?: string; demo?: boolean; status?: string } = {},
) {
  const result = recordPayment(
    state,
    {
      dealId,
      quoteId,
      amount: options.amount,
      currency: options.currency,
      provider: options.demo ? 'demo' : 'manual',
      status: options.status,
      externalId: options.externalId ?? `pay-${dealId}-${quoteId}`,
      demo: options.demo ?? false,
    },
    'Test Operator',
  );
  if (!result.ok) throw new Error(`recordPayment failed: ${result.error}`);
  return result;
}
