import type { Express } from 'express';
import {
  appendAudit,
  loadDb,
  mutateCreateCampaign,
  mutateCreateLead,
  mutateDeleteLead,
  mutateToggleCampaign,
  mutateUpdateLead,
  saveDb,
} from '../db.ts';
import { updateCloudflareAgentLeadStage } from '../cloudflare.ts';
import {
  parseCampaign,
  parseCreateLead,
  parseLeadUpdate,
  parsePositiveId,
  parseSettingsPatch,
} from '../requestValidation';
import type { RouteContext } from './context.ts';

/**
 * LeadPulse21 CRM routes: leads (create/update/delete/enrich), campaigns,
 * automation rules, notifications, security sessions, settings.
 * Handlers extracted verbatim from the former createApp() in server.ts.
 */
export function registerCrmRoutes(app: Express, ctx: RouteContext): void {
  // LeadPulse21 & CRM Leads
  app.post('/api/leads', async (req, res) => {
    const parsed = parseCreateLead(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const { state, lead } = await mutateCreateLead(parsed.value);
    const eco = await ctx.fetchEcosystemCached(false);
    return res.status(201).json({ state: ctx.mergeIntoState(state, eco), lead });
  });

  app.patch('/api/leads/:id', async (req, res) => {
    const id = parsePositiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Lead ID must be a positive integer.' });
    const parsed = parseLeadUpdate(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const patch = parsed.value;
    const base = await loadDb();
    const eco = await ctx.fetchEcosystemCached(false);
    const hydrated = ctx.mergeIntoState(base, eco);
    const targetLead = hydrated.leads.find((l) => l.id === id);

    if (targetLead?.externalId && patch.stage) {
      await updateCloudflareAgentLeadStage(targetLead.externalId, patch.stage);
      ctx.invalidateEcosystemCache();
    }

    const existsLocally = base.leads.some((l) => l.id === id);
    if (!existsLocally && targetLead) {
      base.leads.unshift({ ...targetLead, ...patch, id });
      await saveDb(base);
      const refreshedEco = await ctx.fetchEcosystemCached(true);
      return res.json(ctx.mergeIntoState(await loadDb(), refreshedEco));
    }

    const result = await mutateUpdateLead(id, patch);
    if (result.error) {
      return res.status(404).json({ error: result.error });
    }
    return res.json(ctx.mergeIntoState(result.state, eco));
  });

  app.delete('/api/leads/:id', async (req, res) => {
    const id = parsePositiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Lead ID must be a positive integer.' });
    const state = await mutateDeleteLead(id);
    const eco = await ctx.fetchEcosystemCached(false);
    return res.json(ctx.mergeIntoState(state, eco));
  });

  // Waterfall enrichment batch runner
  app.post('/api/leads/enrich-all', async (_req, res) => {
    const state = await loadDb();
    let updatedCount = 0;
    state.leads = state.leads.map((lead) => {
      if (!lead.enriched) {
        updatedCount += 1;
        return {
          ...lead,
          enriched: true,
          whatsappVerified: true,
          score: Math.min(98, lead.score + 9),
        };
      }
      return lead;
    });
    appendAudit(state, 'Waterfall Engine', `Enriched ${updatedCount} pending local B2B lead records`);
    const saved = await saveDb(state);
    const eco = await ctx.fetchEcosystemCached(false);
    return res.json({ state: ctx.mergeIntoState(saved, eco), updatedCount });
  });

  // Real prospect discovery via Google Places API. Missing contact details stay empty/unverified.
  app.post('/api/leads/discover', async (req, res) => {
    const region = typeof req.body?.region === 'string' ? req.body.region.trim().slice(0, 120) : '';
    const industry = typeof req.body?.industry === 'string' ? req.body.industry.trim().slice(0, 120) : '';
    const maxResults = Number(req.body?.maxResults ?? 20);
    const requireEmail = req.body?.requireEmail === true;
    const requireWhatsApp = req.body?.requireWhatsApp === true;
    if (!region || !industry || !Number.isInteger(maxResults) || maxResults < 1 || maxResults > 20) return res.status(400).json({ error: 'Provide a region, industry, and maxResults between 1 and 20.' });
    const apiKey = process.env.GOOGLE_PLACES_API_KEY || process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) return res.status(503).json({ error: 'Lead discovery is not connected. Add GOOGLE_PLACES_API_KEY to the server environment, then retry.' });
    const response = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.websiteUri,places.nationalPhoneNumber,places.googleMapsUri' },
      body: JSON.stringify({ textQuery: industry + ' businesses in ' + region, pageSize: Math.min(maxResults, 20) }),
    });
    if (!response.ok) return res.status(502).json({ error: 'Google Places discovery failed (' + response.status + ').', detail: (await response.text()).slice(0, 500) });
    const data = await response.json() as { places?: Array<{ id?: string; displayName?: { text?: string }; formattedAddress?: string; websiteUri?: string; nationalPhoneNumber?: string; googleMapsUri?: string }> };
    const existing = await loadDb();
    const known = new Set(existing.leads.map((lead) => (lead.website || lead.company).trim().toLowerCase()));
    let added = 0;
    let skipped = 0;
    for (const place of (data.places || []).slice(0, maxResults)) {
      const company = place.displayName?.text?.trim();
      if (!company) { skipped++; continue; }
      const key = (place.websiteUri || company).trim().toLowerCase();
      if (known.has(key)) { skipped++; continue; }
      const phone = place.nationalPhoneNumber?.trim() || '';
      if (requireEmail || (requireWhatsApp && !phone)) { skipped++; continue; }
      await mutateCreateLead({ name: 'Contact not identified', company, email: '', phone, whatsapp: '', emailStatus: 'unknown', whatsappStatus: 'unknown', country: region, city: place.formattedAddress || '', industry, stage: 'New', score: 0, dealValue: 0, enriched: false, whatsappVerified: false, notes: 'Business listing discovered. Decision-maker, email, WhatsApp availability, and specific business need require verification.', need: '', needEvidence: '', website: place.websiteUri || '', source: 'Google Places', sourceUrl: place.googleMapsUri || '', externalId: place.id || '' });
      known.add(key);
      added++;
    }
    const saved = await loadDb();
    const eco = await ctx.fetchEcosystemCached(false);
    return res.json({ state: ctx.mergeIntoState(saved, eco), added, skipped, discovered: (data.places || []).length });
  });

  // Campaigns
  app.post('/api/campaigns', async (req, res) => {
    const parsed = parseCampaign(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const state = await mutateCreateCampaign(parsed.value);
    const eco = await ctx.fetchEcosystemCached(false);
    return res.status(201).json(ctx.mergeIntoState(state, eco));
  });

  app.post('/api/campaigns/:id/toggle', async (req, res) => {
    const id = parsePositiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Campaign ID must be a positive integer.' });
    const state = await mutateToggleCampaign(id);
    const eco = await ctx.fetchEcosystemCached(false);
    return res.json(ctx.mergeIntoState(state, eco));
  });

  // Automation Rules
  app.post('/api/automation/:key/toggle', async (req, res) => {
    const { key } = req.params;
    const state = await loadDb();
    const rule = state.automationRules.find((r) => r.key === key);
    if (!rule) {
      return res.status(404).json({ error: 'Automation rule not found.' });
    }
    rule.enabled = !rule.enabled;
    appendAudit(
      state,
      'PlayBeat Admin',
      `Automation rule "${rule.name}" switched ${rule.enabled ? 'ON' : 'OFF'}`,
    );
    return res.json(await saveDb(state));
  });

  // Notifications
  app.post('/api/notifications/read-all', async (_req, res) => {
    const state = await loadDb();
    state.notifications = state.notifications.map((n) => ({ ...n, read: true }));
    return res.json(await saveDb(state));
  });

  // Security & Sessions
  app.delete('/api/security/sessions/:id', async (req, res) => {
    const { id } = req.params;
    const state = await loadDb();
    const target = state.sessions.find((s) => s.id === id);
    if (!target) {
      return res.status(404).json({ error: 'Session not found.' });
    }
    if (target.current) {
      return res.status(400).json({ error: 'Cannot revoke active primary workstation session.' });
    }
    state.sessions = state.sessions.filter((s) => s.id !== id);
    appendAudit(state, 'PlayBeat Admin', `Revoked remote session ${target.device} (${target.ip})`, 'warning');
    return res.json(await saveDb(state));
  });

  // Settings
  app.patch('/api/settings', async (req, res) => {
    const parsed = parseSettingsPatch(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const state = await loadDb();
    state.settings = {
      ...state.settings,
      ...parsed.value,
    };
    appendAudit(state, 'PlayBeat Admin', 'Workspace organization & security policy updated');
    return res.json(await saveDb(state));
  });
}
