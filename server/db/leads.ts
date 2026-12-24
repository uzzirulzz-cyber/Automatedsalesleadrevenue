// server/db/leads.ts — lead mutations
// Extracted from server/db.ts (Phase 1: module separation)

import type { EcosystemState, Lead, LeadStage } from '../../src/types.ts';
import { appendAudit } from './state.ts';
import { loadDb, saveDb } from './connection.ts';

export async function mutateCreateLead(
  payload: Partial<Lead>,
): Promise<{ state: EcosystemState; lead: Lead }> {
  const state = await loadDb();
  const newLead: Lead = {
    id: Date.now(),
    ...(payload.externalId ? { externalId: String(payload.externalId) } : {}),
    name: String(payload.name || '').trim(),
    company: String(payload.company || '').trim(),
    email: String(payload.email || '').trim(),
    phone: String(payload.phone || '—').trim(),
    country: String(payload.country || 'Global').trim(),
    industry: String(payload.industry || 'Technology').trim(),
    stage: (payload.stage as LeadStage) || 'New',
    score: typeof payload.score === 'number' ? Math.max(0, Math.min(100, Math.round(payload.score))) : 0,
    dealValue: typeof payload.dealValue === 'number' ? Math.max(0, payload.dealValue) : 0,
    enriched: Boolean(payload.enriched),
    whatsappVerified: Boolean(payload.whatsappVerified),
    notes: String(payload.notes || '').trim(),
    followUp: String(payload.followUp || ''),
    createdAt: new Date().toISOString().slice(0, 10),
    ...(payload.website ? { website: String(payload.website) } : {}),
    ...(payload.source ? { source: String(payload.source) } : {}),
    ...(payload.contactRole ? { contactRole: String(payload.contactRole) } : {}),
    ...(payload.whatsapp ? { whatsapp: String(payload.whatsapp) } : {}),
    ...(payload.whatsappStatus ? { whatsappStatus: payload.whatsappStatus } : {}),
    ...(payload.emailStatus ? { emailStatus: payload.emailStatus } : {}),
    ...(payload.city ? { city: String(payload.city) } : {}),
    ...(payload.need ? { need: String(payload.need) } : {}),
    ...(payload.needEvidence ? { needEvidence: String(payload.needEvidence) } : {}),
    ...(payload.sourceUrl ? { sourceUrl: String(payload.sourceUrl) } : {}),
  };

  state.leads.unshift(newLead);
  appendAudit(state, 'PlayBeat Admin', `Lead created: ${newLead.name} (${newLead.company})`);
  return { state: await saveDb(state), lead: newLead };
}

export async function mutateUpdateLead(
  id: number,
  patch: Partial<Lead>,
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();
  const idx = state.leads.findIndex((l: Lead) => l.id === id);
  if (idx === -1) return { state, error: 'Lead not found.' };

  state.leads[idx] = {
    ...state.leads[idx],
    ...patch,
    id,
  };
  appendAudit(state, 'PlayBeat Admin', `Lead updated: ${state.leads[idx].name} -> ${state.leads[idx].stage}`);
  return { state: await saveDb(state) };
}

export async function mutateDeleteLead(id: number): Promise<EcosystemState> {
  const state = await loadDb();
  const target = state.leads.find((l: Lead) => l.id === id);
  state.leads = state.leads.filter((l: Lead) => l.id !== id);
  if (target) {
    appendAudit(state, 'PlayBeat Admin', `Lead removed: ${target.name} (${target.company})`, 'warning');
  }
  return saveDb(state);
}
