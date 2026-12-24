import type { Express } from 'express';
import type { CloudflareEcosystemData, EcosystemState, TradeAssetSymbol } from '../../src/types.ts';
import { getCloudflareEcosystemData } from '../cloudflare.ts';
import { mergeCloudflareIntoState } from './mergeState.ts';

export interface MarketsCache {
  quotes: Record<TradeAssetSymbol, number>;
  at: number;
  source: string;
}

/**
 * Per-application route context. Owns the cross-route caches that previously
 * lived as createApp() closures (ecosystem + markets), plus the sales-agent
 * environment. Route modules receive this instead of reaching for globals.
 */
export interface RouteContext {
  /** Sales-agent environment: Cloudflare Worker bindings or process.env. */
  salesEnv: any;
  /** Cached ecosystem fetch (20s TTL) unless forced. */
  fetchEcosystemCached(force?: boolean): Promise<CloudflareEcosystemData>;
  /** Drop the cached ecosystem snapshot (used after external mutations). */
  invalidateEcosystemCache(): void;
  /** Pure local-state x Cloudflare merge. */
  mergeIntoState(base: EcosystemState, eco: CloudflareEcosystemData): EcosystemState;
  getMarketsCache(): MarketsCache | null;
  setMarketsCache(cache: MarketsCache): void;
}

export function createRouteContext(salesEnv: any): RouteContext {
  let cachedEco: { data: CloudflareEcosystemData; at: number } | null = null;
  let cachedMarkets: MarketsCache | null = null;

  return {
    salesEnv,
    async fetchEcosystemCached(force = false) {
      if (!force && cachedEco && Date.now() - cachedEco.at < 20_000) {
        return cachedEco.data;
      }
      const data = await getCloudflareEcosystemData();
      cachedEco = { data, at: Date.now() };
      return data;
    },
    invalidateEcosystemCache() {
      cachedEco = null;
    },
    mergeIntoState: mergeCloudflareIntoState,
    getMarketsCache() {
      return cachedMarkets;
    },
    setMarketsCache(cache: MarketsCache) {
      cachedMarkets = cache;
    },
  };
}

/** Convenience type for route module registrations. */
export type RouteRegistrar = (app: Express, ctx: RouteContext) => void;
