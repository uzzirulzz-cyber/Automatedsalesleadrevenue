// server/db/campaigns.ts — campaign mutations
// Extracted from server/db.ts (Phase 1: module separation)

import type { EcosystemState } from '../../src/types.ts';
import { appendAudit } from './state.ts';
import { loadDb, saveDb } from './connection.ts';

export async function mutateCreateCampaign(payload: {
  name: string;
  industry: string;
  region: string;
  channel?: 'WhatsApp' | 'Multi-Channel' | 'Email + WhatsApp';
}): Promise<EcosystemState> {
  const state = await loadDb();
  const newCampaign = {
    id: Date.now(),
    name: payload.name.trim(),
    industry: payload.industry,
    region: payload.region,
    channel: payload.channel || 'WhatsApp',
    status: 'Running' as const,
    leads: state.leads.length,
    sent: 0,
    replyRate: 0,
    roiPct: 0,
    createdAt: new Date().toISOString().slice(0, 10),
  };
  state.campaigns.unshift(newCampaign);
  appendAudit(state, 'PlayBeat Admin', `Campaign created: ${newCampaign.name} (${newCampaign.region})`);
  return saveDb(state);
}

export async function mutateToggleCampaign(id: number): Promise<EcosystemState> {
  const state = await loadDb();
  const c = state.campaigns.find((x: { id: number }) => x.id === id);
  if (c) {
    c.status = c.status === 'Running' ? 'Paused' : 'Running';
    appendAudit(state, 'PlayBeat Admin', `Campaign ${c.status.toLowerCase()}: ${c.name}`);
  }
  return saveDb(state);
}
