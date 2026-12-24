import type { Express } from 'express';
import type { TradeAssetSymbol } from '../../src/types.ts';
import { loadDb, resetDb } from '../db.ts';
import { isMockMode } from '../mockMode.ts';
import { operatorAuthEnabled } from '../operatorAuth.ts';
import type { RouteContext } from './context.ts';

/**
 * Core routes: health probe, workspace state, spot markets, cache reset.
 * Handlers extracted verbatim from the former createApp() in server.ts.
 */
export function registerCoreRoutes(app: Express, ctx: RouteContext): void {
  const reqLogHealthError = (error: unknown) =>
    console.error('[Health] Storage probe failed:', error instanceof Error ? error.message : 'unknown error');

  // Health & DB state. Never report readiness without a successful storage probe.
  app.get('/api/health', async (_req, res) => {
    try {
      if (ctx.salesEnv?.DB?.prepare) {
        const workspace = (await ctx.salesEnv.DB.prepare('SELECT id FROM ecosystem_state WHERE id = ?')
          .bind('workspace')
          .first()) as { id: string } | null;
        if (!workspace) throw new Error('Workspace state row is unavailable.');
      } else {
        // Local/Mongo/Neon mode: force the configured persistence adapter to load.
        await loadDb();
      }
      return res.status(200).json({
        ok: true,
        timestamp: new Date().toISOString(),
        dbReady: true,
        storage: ctx.salesEnv?.DB?.prepare ? 'cloudflare-d1' : 'configured-workspace-adapter',
        mockMode: isMockMode(),
        operatorAuth: operatorAuthEnabled(),
      });
    } catch (error) {
      reqLogHealthError(error);
      return res.status(503).json({
        ok: false,
        timestamp: new Date().toISOString(),
        dbReady: false,
        error: 'Database health check failed.',
      });
    }
  });

  app.get('/api/state', async (_req, res) => {
    const base = await loadDb();
    const eco = await ctx.fetchEcosystemCached(false);
    res.json(ctx.mergeIntoState(base, eco));
  });

  app.get('/api/markets', async (_req, res) => {
    const cachedMarkets = ctx.getMarketsCache();
    if (cachedMarkets && Date.now() - cachedMarkets.at < 25_000) {
      return res.json(cachedMarkets);
    }
    const syms: TradeAssetSymbol[] = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB'];
    const quotes: Record<TradeAssetSymbol, number> = { BTC: 0, ETH: 0, SOL: 0, XRP: 0, BNB: 0 };
    await Promise.all(
      syms.map(async (sym) => {
        try {
          const r = await fetch(`https://api.coinbase.com/v2/prices/${sym}-USD/spot`);
          const j = (await r.json()) as { data?: { amount?: string } };
          const val = Number(j?.data?.amount);
          if (Number.isFinite(val) && val > 0) quotes[sym] = val;
        } catch {
          // Leave 0 if live spot feed unreachable
        }
      }),
    );
    const fresh = { quotes, at: Date.now(), source: 'api.coinbase.com' };
    ctx.setMarketsCache(fresh);
    return res.json(fresh);
  });

  // Reset local cache and re-sync live Cloudflare truth
  app.post('/api/reset', async (_req, res) => {
    const base = await resetDb();
    const eco = await ctx.fetchEcosystemCached(true);
    return res.json(ctx.mergeIntoState(base, eco));
  });
}
