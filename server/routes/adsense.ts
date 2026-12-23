import type { Express } from 'express';
import type {
  AdsenseAccount,
  AdsenseSite,
  AdsenseReport,
  Ga4Property,
  Ga4Report,
  GoogleAdsenseGa4DomainMapping,
  GoogleAdsenseGa4SyncResult,
} from '../../src/types.ts';
import {
  appendAudit,
  loadDb,
  saveDb,
} from '../db.ts';
import {
  createAdsenseSite,
  generateAdsenseReport,
  listAdsenseAccounts,
  listAdsenseSites,
  listGa4Properties,
  runGa4Report,
  syncDomainAdsenseGa4,
} from '../adsense.ts';
import {
  getSessionEntry,
} from '../oauthHelpers.ts';
import type { RouteContext } from './context.ts';

const ADSENSE_GA4_MAPPINGS_KEY = 'adsense_ga4_domain_mappings';

function requireSession(sid: string | undefined): { accessToken: string } {
  const entry = getSessionEntry(sid);
  if (!entry) {
    throw new Error('Google OAuth session not found. Authorize AdSense/GA4 access.');
  }
  return { accessToken: entry.accessToken };
}

function loadMappings(dbState: any): GoogleAdsenseGa4DomainMapping[] {
  const raw = dbState?.settings?.adsenseGa4DomainMappings;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveMappings(dbState: any, mappings: GoogleAdsenseGa4DomainMapping[]): any {
  const next = { ...dbState };
  if (!next.settings) next.settings = {};
  next.settings.adsenseGa4DomainMappings = JSON.stringify(mappings);
  return next;
}

export function registerAdsenseRoutes(app: Express, _ctx: RouteContext): void {
  // List AdSense accounts
  app.get('/api/adsense/accounts', async (req, res) => {
    try {
      const sid = req.cookies?.['oauth_session'] as string | undefined;
      const session = requireSession(sid);
      const accounts = await listAdsenseAccounts(session);
      return res.json({ accounts });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to list AdSense accounts.' });
    }
  });

  // List AdSense sites for an account
  app.get('/api/adsense/accounts/:accountId/sites', async (req, res) => {
    try {
      const sid = req.cookies?.['oauth_session'] as string | undefined;
      const session = requireSession(sid);
      const { accountId } = req.params;
      if (!accountId || typeof accountId !== 'string') {
        return res.status(400).json({ error: 'accountId is required.' });
      }
      const sites = await listAdsenseSites(session, accountId);
      return res.json({ sites });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to list AdSense sites.' });
    }
  });

  // Add a site to an AdSense account
  app.post('/api/adsense/accounts/:accountId/sites', async (req, res) => {
    try {
      const sid = req.cookies?.['oauth_session'] as string | undefined;
      const session = requireSession(sid);
      const { accountId } = req.params;
      const { domain } = req.body ?? {};
      if (!accountId || typeof accountId !== 'string') {
        return res.status(400).json({ error: 'accountId is required.' });
      }
      if (!domain || typeof domain !== 'string') {
        return res.status(400).json({ error: 'domain is required.' });
      }
      const site = await createAdsenseSite(session, accountId, domain.trim());
      return res.json({ site });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to add AdSense site.' });
    }
  });

  // Generate AdSense report
  app.get('/api/adsense/accounts/:accountId/reports', async (req, res) => {
    try {
      const sid = req.cookies?.['oauth_session'] as string | undefined;
      const session = requireSession(sid);
      const { accountId } = req.params;
      const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
      const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
      const siteId = typeof req.query.siteId === 'string' ? req.query.siteId : undefined;
      if (!accountId || typeof accountId !== 'string') {
        return res.status(400).json({ error: 'accountId is required.' });
      }
      if (!startDate || !endDate) {
        return res.status(400).json({ error: 'startDate and endDate are required.' });
      }
      const report = await generateAdsenseReport(session, accountId, startDate, endDate, siteId);
      return res.json({ report });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'AdSense report generation failed.' });
    }
  });

  // List GA4 properties (placeholder - user supplies property ID)
  app.get('/api/ga4/properties', async (req, res) => {
    try {
      const sid = req.cookies?.['oauth_session'] as string | undefined;
      const session = requireSession(sid);
      const properties = await listGa4Properties(session);
      return res.json({ properties });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to list GA4 properties.' });
    }
  });

  // Run GA4 report
  app.post('/api/ga4/properties/:propertyId/report', async (req, res) => {
    try {
      const sid = req.cookies?.['oauth_session'] as string | undefined;
      const session = requireSession(sid);
      const { propertyId } = req.params;
      const { startDate, endDate } = req.body ?? {};
      if (!propertyId || typeof propertyId !== 'string') {
        return res.status(400).json({ error: 'propertyId is required.' });
      }
      if (!startDate || !endDate) {
        return res.status(400).json({ error: 'startDate and endDate are required.' });
      }
      const report = await runGa4Report(session, propertyId, startDate, endDate);
      return res.json({ report });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'GA4 report failed.' });
    }
  });

  // List domain mappings
  app.get('/api/adsense-ga4/mappings', async (_req, res) => {
    try {
      const dbState = await loadDb();
      const mappings = loadMappings(dbState);
      return res.json({ mappings });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load mappings.' });
    }
  });

  // Create or update a domain mapping
  app.post('/api/adsense-ga4/mappings', async (req, res) => {
    try {
      const sid = req.cookies?.['oauth_session'] as string | undefined;
      requireSession(sid); // ensure authenticated
      const {
        domain,
        sourceId,
        adsenseAccountId,
        adsenseAccountName,
        adsenseSiteId,
        adsenseSiteName,
        ga4PropertyId,
        ga4PropertyName,
        active,
      } = req.body ?? {};
      if (!domain || !sourceId) {
        return res.status(400).json({ error: 'domain and sourceId are required.' });
      }
      const dbState = await loadDb();
      const mappings = loadMappings(dbState);
      const now = new Date().toISOString();
      const existing = mappings.findIndex((m) => m.domain === domain);
      const mapping: GoogleAdsenseGa4DomainMapping = {
        id: existing >= 0 ? mappings[existing].id : `mapping-${crypto.randomUUID().slice(0, 8)}`,
        domain: String(domain),
        sourceId: String(sourceId),
        adsenseAccountId: adsenseAccountId ? String(adsenseAccountId) : undefined,
        adsenseAccountName: adsenseAccountName ? String(adsenseAccountName) : undefined,
        adsenseSiteId: adsenseSiteId ? String(adsenseSiteId) : undefined,
        adsenseSiteName: adsenseSiteName ? String(adsenseSiteName) : undefined,
        ga4PropertyId: ga4PropertyId ? String(ga4PropertyId) : undefined,
        ga4PropertyName: ga4PropertyName ? String(ga4PropertyName) : undefined,
        active: Boolean(active),
        lastSyncedAt: existing >= 0 ? mappings[existing].lastSyncedAt : undefined,
        syncStatus: existing >= 0 ? mappings[existing].syncStatus : 'idle',
        syncError: existing >= 0 ? mappings[existing].syncError : undefined,
        createdAt: existing >= 0 ? mappings[existing].createdAt : now,
        updatedAt: now,
      };
      const next = existing >= 0 ? [...mappings] : [...mappings];
      if (existing >= 0) next[existing] = mapping;
      else next.push(mapping);
      const saved = saveMappings(dbState, next);
      await appendAudit(
        saved,
        'AdSense/GA4',
        `Registered mapping for ${domain} (AdSense: ${adsenseAccountId || '—'}, GA4: ${ga4PropertyId || '—'})`,
      );
      await saveDb(saved);
      return res.json({ mapping });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to save mapping.' });
    }
  });

  // Sync all active domains
  app.post('/api/adsense-ga4/sync', async (req, res) => {
    try {
      const sid = req.cookies?.['oauth_session'] as string | undefined;
      const session = requireSession(sid);
      const dbState = await loadDb();
      const mappings = loadMappings(dbState);
      const activeMappings = mappings.filter((m) => m.active);
      const results: GoogleAdsenseGa4SyncResult[] = [];
      const nextMappings = [...mappings];

      for (const mapping of activeMappings) {
        const result = await syncDomainAdsenseGa4(session, mapping.domain, {
          adsenseAccountId: mapping.adsenseAccountId,
          adsenseSiteId: mapping.adsenseSiteId,
          ga4PropertyId: mapping.ga4PropertyId,
        });
        results.push(result);
        const idx = nextMappings.findIndex((m) => m.id === mapping.id);
        if (idx >= 0) {
          nextMappings[idx] = {
            ...nextMappings[idx],
            lastSyncedAt: new Date().toISOString(),
            syncStatus: (result.adsense.synced || result.ga4.synced) && !result.adsense.error && !result.ga4.error
              ? 'success'
              : 'failed',
            syncError: result.adsense.error || result.ga4.error || undefined,
            updatedAt: new Date().toISOString(),
          };
        }
      }

      const saved = saveMappings(dbState, nextMappings);
      await appendAudit(
        saved,
        'AdSense/GA4',
        `Synced ${activeMappings.length} domain mapping(s): ${results.filter(r => r.adsense.synced || r.ga4.synced).length} succeeded.`,
      );
      await saveDb(saved);

      return res.json({ results });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Sync failed.' });
    }
  });
}
