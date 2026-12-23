import type { Express } from 'express';
import { mutatePointsAction, mutateTrade, mutateWalletTransaction } from '../db.ts';
import { parsePointsAction, parseTrade, parseWalletTransaction } from '../requestValidation.ts';
import type { RouteContext } from './context.ts';

/**
 * Finance routes: wallet transactions, digital asset exchange trades, points.
 * Handlers extracted verbatim from the former createApp() in server.ts.
 */
export function registerFinanceRoutes(app: Express, ctx: RouteContext): void {
  // Wallet transactions
  app.post('/api/wallet/transaction', async (req, res) => {
    const parsed = parseWalletTransaction(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const { kind, amount, destination } = parsed.value;
    const result = await mutateWalletTransaction(kind, amount, destination);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    const eco = await ctx.fetchEcosystemCached(false);
    return res.json(ctx.mergeIntoState(result.state, eco));
  });

  // Digital Asset Exchange trades
  app.post('/api/trade', async (req, res) => {
    const parsed = parseTrade(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const { side, symbol, quantity, unitPrice } = parsed.value;
    const result = await mutateTrade(side, symbol, quantity, unitPrice);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    const eco = await ctx.fetchEcosystemCached(false);
    return res.json(ctx.mergeIntoState(result.state, eco));
  });

  // Points & Rewards
  app.post('/api/points/action', async (req, res) => {
    const parsed = parsePointsAction(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const result = await mutatePointsAction(parsed.value.action, parsed.value);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    return res.json(result.state);
  });
}
