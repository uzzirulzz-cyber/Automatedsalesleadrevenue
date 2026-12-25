import { describe, expect, it } from 'vitest';
import { buildLeadEditPatch } from '../src/lib/leadEdit';
import { parseLeadUpdate } from '../server/requestValidation/crm';
import type { Lead } from '../src/types';

const historical: Lead = {
  id: 1,
  externalId: 'PB-L-0001',
  source: 'Cloudflare D1 · playbeat-sales-agent',
  name: 'Director (public site)',
  company: 'Example Corp',
  email: '',
  phone: 'Website contact form',
  country: 'UAE',
  industry: 'Real Estate',
  stage: 'Proposal',
  score: 70,
  dealValue: 0,
  enriched: false,
  whatsappVerified: false,
  notes: 'Prior payment evidence. ',
  followUp: '',
  createdAt: '2026-12-25',
};

describe('lead edit patch', () => {
  it('sends only an explicitly changed canonical email and no invented verification or amount', () => {
    const patch = buildLeadEditPatch(historical, {
      ...historical,
      email: 'info@example.com',
      notes: historical.notes.trim(),
    });
    expect(patch).toEqual({ email: 'info@example.com' });
    expect(parseLeadUpdate(patch)).toEqual({
      ok: true,
      value: { email: 'info@example.com' },
    });
  });
  it('does not manufacture a default deal value or send an unchanged payload', () => {
    expect(buildLeadEditPatch(historical, historical)).toEqual({});
    expect(buildLeadEditPatch({ ...historical, dealValue: 15000 }, historical)).toEqual({ dealValue: 0 });
  });
  it('keeps a legacy email change separate from other actual changes', () => {
    expect(() =>
      buildLeadEditPatch(historical, {
        ...historical,
        email: 'info@example.com',
        notes: 'Changed',
      }),
    ).toThrow(/separately/);
  });
  it('supports other legitimate local changes without verifying WhatsApp', () => {
    expect(
      buildLeadEditPatch(
        { ...historical, externalId: undefined, source: 'manual' },
        { ...historical, phone: '+1234567890', email: 'info@example.com' },
      ),
    ).toEqual({ phone: '+1234567890', email: 'info@example.com' });
  });
});
