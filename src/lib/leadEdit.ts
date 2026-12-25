import type { Lead } from '../types';

/** An unpriced lead is zero, not an invented commercial estimate. */
export function parseLeadDealValue(value: string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000_000) {
    throw new Error('Enter a non-negative deal value within the supported limit.');
  }
  return amount;
}

/** Only patch fields that the operator actually changed; never invent verification or value. */
export function buildLeadEditPatch(
  original: Lead,
  draft: Pick<
    Lead,
    'name' | 'company' | 'email' | 'phone' | 'country' | 'industry' | 'stage' | 'dealValue' | 'notes'
  >,
): Partial<Lead> {
  const patch: Partial<Lead> = {};
  const textFields = ['name', 'company', 'email', 'phone', 'country', 'industry', 'notes'] as const;
  for (const key of textFields) {
    const next = draft[key].trim();
    if (next !== (original[key] || '').trim()) patch[key] = next;
  }
  if (draft.stage !== original.stage) patch.stage = draft.stage;
  if (draft.dealValue !== original.dealValue) {
    if (!Number.isFinite(draft.dealValue) || draft.dealValue < 0)
      throw new Error('Enter a non-negative deal value.');
    patch.dealValue = draft.dealValue;
  }
  if (
    original.externalId &&
    original.source?.endsWith('playbeat-sales-agent') &&
    patch.email !== undefined &&
    Object.keys(patch).length > 1
  ) {
    throw new Error('Save the legacy company email separately, then edit other lead details.');
  }
  return patch;
}
