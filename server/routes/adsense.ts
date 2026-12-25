import type { Express } from 'express';
import type { GoogleAdsenseGa4DomainMapping, GoogleAdsenseGa4SyncResult } from '../../src/types.ts';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import {
  createAdsenseSite,
  generateAdsenseReport,
  listAdsenseAccounts,
  listAdsensePayments,
  listAdsenseSites,
  listGa4Properties,
  runGa4Report,
  syncDomainAdsenseGa4,
} from '../adsense.ts';
import { getSessionEntry } from '../oauthHelpers.ts';
import { validate } from '../validation.ts';
import {
  adsenseAccountIdParam,
  adsenseGa4MappingBody,
  adsenseReportQuery,
  adsenseSiteBody,
  ga4PropertyIdParam,
  ga4ReportBody,
} from '../schemas/adsense.ts';
import type { RouteContext } from './context.ts';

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
  app.get(
    '/api/adsense/accounts/:accountId/sites',
    validate('params', adsenseAccountIdParam),
    async (req, res) => {
      try {
        const sid = req.cookies?.['oauth_session'] as string | undefined;
        const session = requireSession(sid);
        const { accountId } = req.validated!.params as { accountId: string };
        const sites = await listAdsenseSites(session, accountId);
        return res.json({ sites });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Failed to list AdSense sites.' });
      }
    },
  );

  // Verify a site already listed in AdSense (the v2 API does not support adding sites).
  app.post(
    '/api/adsense/accounts/:accountId/sites',
    validate('params', adsenseAccountIdParam),
    validate('body', adsenseSiteBody),
    async (req, res) => {
      try {
        const sid = req.cookies?.['oauth_session'] as string | undefined;
        const session = requireSession(sid);
        const { accountId } = req.validated!.params as { accountId: string };
        const { domain } = req.validated!.body as { domain: string };
        const site = await createAdsenseSite(session, accountId, domain.trim());
        return res.json({ site });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Failed to verify AdSense site.' });
      }
    },
  );

  // Publisher-level payments: no domain attribution and no CRM cash accounting.
  app.get(
    '/api/adsense/accounts/:accountId/payments',
    validate('params', adsenseAccountIdParam),
    async (req, res) => {
      try {
        const session = requireSession(req.cookies?.['oauth_session'] as string | undefined);
        const { accountId } = req.validated!.params as { accountId: string };
        const payments = await listAdsensePayments(session, accountId);
        return res.json({ payments });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'Failed to load publisher payments.' });
      }
    },
  );

  // Generate AdSense report
  app.get(
    '/api/adsense/accounts/:accountId/reports',
    validate('params', adsenseAccountIdParam),
    validate('query', adsenseReportQuery),
    async (req, res) => {
      try {
        const sid = req.cookies?.['oauth_session'] as string | undefined;
        const session = requireSession(sid);
        const { accountId } = req.validated!.params as { accountId: string };
        const { startDate, endDate, siteId } = req.validated!.query as {
          startDate: string;
          endDate: string;
          siteId?: string;
        };
        const report = await generateAdsenseReport(session, accountId, startDate, endDate, siteId);
        return res.json({ report });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'AdSense report generation failed.' });
      }
    },
  );

  // List accessible GA4 property summaries through Analytics Admin API.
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
  app.post(
    '/api/ga4/properties/:propertyId/report',
    validate('params', ga4PropertyIdParam),
    validate('body', ga4ReportBody),
    async (req, res) => {
      try {
        const sid = req.cookies?.['oauth_session'] as string | undefined;
        const session = requireSession(sid);
        const { propertyId } = req.validated!.params as { propertyId: string };
        const { startDate, endDate, domain } = req.validated!.body as {
          startDate: string;
          endDate: string;
          domain?: string;
        };
        const report = await runGa4Report(session, propertyId, startDate, endDate, domain);
        return res.json({ report });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'GA4 report failed.' });
      }
    },
  );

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
  app.post('/api/adsense-ga4/mappings', validate('body', adsenseGa4MappingBody), async (req, res) => {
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
      } = req.validated!.body as {
        domain: string;
        sourceId: string;
        adsenseAccountId?: string;
        adsenseAccountName?: string;
        adsenseSiteId?: string;
        adsenseSiteName?: string;
        ga4PropertyId?: string;
        ga4PropertyName?: string;
        active?: boolean;
      };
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
        lastSyncedAt:
          existing >= 0 &&
          mappings[existing].adsenseAccountId === adsenseAccountId &&
          mappings[existing].adsenseSiteId === adsenseSiteId &&
          mappings[existing].ga4PropertyId === ga4PropertyId
            ? mappings[existing].lastSyncedAt
            : undefined,
        lastResult:
          existing >= 0 &&
          mappings[existing].adsenseAccountId === adsenseAccountId &&
          mappings[existing].adsenseSiteId === adsenseSiteId &&
          mappings[existing].ga4PropertyId === ga4PropertyId
            ? mappings[existing].lastResult
            : undefined,
        syncStatus: 'idle',
        syncError: undefined,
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
      const updated = new Map<
        string,
        { mapping: GoogleAdsenseGa4DomainMapping; result: GoogleAdsenseGa4SyncResult }
      >();

      for (const mapping of activeMappings) {
        const result = await syncDomainAdsenseGa4(session, mapping.domain, {
          adsenseAccountId: mapping.adsenseAccountId,
          adsenseSiteId: mapping.adsenseSiteId,
          ga4PropertyId: mapping.ga4PropertyId,
        });
        results.push(result);
        updated.set(mapping.id, { mapping, result });
      }

      // Reload after provider calls so a slow report cannot overwrite unrelated recent CRM updates.
      const latest = await loadDb();
      const nextMappings = loadMappings(latest).map((current) => {
        const update = updated.get(current.id);
        if (!update || current.updatedAt !== update.mapping.updatedAt) return current;
        const { result } = update;
        const anySuccess = result.adsense.synced || result.ga4.synced;
        return {
          ...current,
          lastResult: result,
          lastSyncedAt: anySuccess ? result.checkedAt : current.lastSyncedAt,
          syncStatus:
            anySuccess && !result.adsense.error && !result.ga4.error
              ? ('success' as const)
              : ('failed' as const),
          syncError: result.adsense.error || result.ga4.error || undefined,
          updatedAt: new Date().toISOString(),
        };
      });
      const saved = saveMappings(latest, nextMappings);
      await appendAudit(
        saved,
        'AdSense/GA4',
        `Synced ${activeMappings.length} domain mapping(s): ${results.filter((r) => r.adsense.synced || r.ga4.synced).length} succeeded.`,
      );
      await saveDb(saved);

      return res.json({ results });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Sync failed.' });
    }
  });
}
