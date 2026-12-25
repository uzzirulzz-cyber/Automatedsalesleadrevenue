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
import { updateCloudflareAgentLeadEmail, updateCloudflareAgentLeadStage } from '../cloudflare.ts';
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

    if (
      targetLead?.externalId &&
      targetLead.source?.endsWith('playbeat-sales-agent') &&
      patch.email !== undefined &&
      patch.email !== targetLead.email
    ) {
      // A merged legacy row masks local shadows. A contact edit must write to its canonical source.
      const otherChanges = (Object.keys(patch) as Array<keyof typeof patch>).filter(
        (key) => key !== 'email' && patch[key] !== targetLead[key],
      );
      if (otherChanges.length) {
        return res
          .status(409)
          .json({ error: 'Save legacy contact email separately from other lead changes.' });
      }
      if (!(await updateCloudflareAgentLeadEmail(targetLead.externalId, patch.email))) {
        return res
          .status(503)
          .json({ error: 'Legacy contact update was not confirmed by the source database.' });
      }
      ctx.invalidateEcosystemCache();
      const refreshed = await ctx.fetchEcosystemCached(true);
      return res.json(ctx.mergeIntoState(base, refreshed));
    }

    if (targetLead?.externalId && patch.stage && patch.stage !== targetLead.stage) {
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

  // Contact-readiness audit. No external contact verification provider is wired to this route.
  // Never fabricate confirmation flags or inflate scores just because an operator runs the audit.
  app.post('/api/leads/enrich-all', async (_req, res) => {
    const base = await loadDb();
    const eco = await ctx.fetchEcosystemCached(false);
    const state = ctx.mergeIntoState(base, eco);
    const missingContactCount = state.leads.filter(
      (lead) =>
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email || '') && !/^\+\d{8,15}$/.test(lead.phone || ''),
    ).length;
    const unverifiedCount = state.leads.filter((lead) => !lead.enriched && !lead.whatsappVerified).length;
    return res.json({
      state,
      updatedCount: 0,
      missingContactCount,
      unverifiedCount,
      message: `Contact readiness checked: ${missingContactCount} lack contact details; ${unverifiedCount} lack verification. No provider verification performed or flags changed.`,
    });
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
    return res.json(ctx.mergeIntoState(await saveDb(state), await ctx.fetchEcosystemCached(false)));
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
