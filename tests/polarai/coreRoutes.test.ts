import request from 'supertest';
import type { Express } from 'express';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../../server.ts';
import { jsonResponse, setupEnvLifecycle } from './helpers.ts';

setupEnvLifecycle();

// ---------------------------------------------------------------------------
// server/routes/core.ts — /api/markets cached Coinbase feed + /api/reset.
// The Express app is a per-file singleton: the FIRST getExpressApp() call in
// this file wins, so no other describe above issues HTTP requests.
// ---------------------------------------------------------------------------

describe('Core routes (server/routes/core.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    // Keep the app on its unconfigured provider error paths.
    delete process.env.NVIDIA_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.POLAR_ACCESS_TOKEN;
    app = await getExpressApp();
  }, 30_000);

  it('GET /api/markets serves live Coinbase spot quotes with api.coinbase.com source', async () => {
    const spot: Record<string, string> = {
      BTC: '65000.25',
      ETH: '3400.5',
      XRP: '0.55',
      BNB: '610.75',
    };
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      const match = url.match(/\/v2\/prices\/([A-Z]+)-USD\/spot$/);
      if (!match) return jsonResponse(200, {});
      if (match[1] === 'SOL') throw new Error('spot feed unreachable'); // degrades to 0
      return jsonResponse(200, { data: { amount: spot[match[1]] } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await request(app).get('/api/markets');

    expect(first.status).toBe(200);
    expect(first.body.source).toBe('api.coinbase.com');
    expect(first.body.quotes).toEqual({
      BTC: 65000.25,
      ETH: 3400.5,
      SOL: 0, // failed symbol stays at the 0 fallback
      XRP: 0.55,
      BNB: 610.75,
    });
    expect(first.body.at).toEqual(expect.any(Number));

    // One fan-out per symbol, hitting the exact Coinbase spot URL pattern.
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const urls = fetchMock.mock.calls.map((c) => String(c[0])).sort();
    expect(urls).toEqual([
      'https://api.coinbase.com/v2/prices/BNB-USD/spot',
      'https://api.coinbase.com/v2/prices/BTC-USD/spot',
      'https://api.coinbase.com/v2/prices/ETH-USD/spot',
      'https://api.coinbase.com/v2/prices/SOL-USD/spot',
      'https://api.coinbase.com/v2/prices/XRP-USD/spot',
    ]);

    // Immediate second request is served from the 25s cache — no refetch.
    const callsBeforeCacheHit = fetchMock.mock.calls.length;
    const second = await request(app).get('/api/markets');
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(fetchMock.mock.calls.length).toBe(callsBeforeCacheHit);
  }, 10_000);

  it('GET /api/markets refetches Coinbase once the 25s TTL expires', async () => {
    const first = await request(app).get('/api/markets');
    expect(first.status).toBe(200);
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      const match = url.match(/\/v2\/prices\/([A-Z]+)-USD\/spot$/);
      if (!match) return jsonResponse(200, {});
      return jsonResponse(200, { data: { amount: '1.23' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    // The cache TTL check is `Date.now() - cachedMarkets.at < 25_000`; fake
    // only the clock (not the timers) so supertest keeps working.
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(first.body.at + 25_500);

    const third = await request(app).get('/api/markets');

    expect(third.status).toBe(200);
    expect(third.body.at).toBe(first.body.at + 25_500); // fresh timestamp from the faked clock
    expect(third.body.quotes).toEqual({ BTC: 1.23, ETH: 1.23, SOL: 1.23, XRP: 1.23, BNB: 1.23 });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(nowSpy).toHaveBeenCalled();
  }, 10_000);

  it('GET /api/health probes the file-backed workspace adapter and reports ready', async () => {
    // Overlaps tests/server.test.ts, but re-exercised here because the
    // /api/health handler lives in routes/core.ts and this file must reach
    // its own core.ts statement-coverage target.
    const response = await request(app).get('/api/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      ok: true,
      dbReady: true,
      storage: 'configured-workspace-adapter',
      mockMode: false,
      operatorAuth: false,
      timestamp: expect.any(String),
    });
  }, 10_000);

  it('GET /api/state merges the file-backed base with the unconfigured ecosystem feed', async () => {
    // GET /api/state is already asserted end-to-end in serverRoutes.test.ts;
    // included once here only because the handler's three statements live in
    // routes/core.ts and count toward this file's core.ts coverage target.
    const response = await request(app).get('/api/state');

    expect(response.status).toBe(200);
    expect(typeof response.body.wallet.usd).toBe('number');
    expect(Array.isArray(response.body.leads)).toBe(true);
    expect(typeof response.body.points.balance).toBe('number');
  }, 10_000);

  it('POST /api/reset restores the default workspace state', async () => {
    // NOTE: intentionally the LAST HTTP test in this file — resetDb()
    // rewrites the shared file-backed store to factory defaults, which would
    // disturb any stateful assertions made after it. (GET /api/state is
    // skipped here because tests/serverRoutes.test.ts already covers it.)
    const response = await request(app).post('/api/reset');

    expect(response.status).toBe(200);
    expect(response.body.wallet.usd).toBe(0);
    expect(response.body.points.balance).toBe(0);
    expect(Array.isArray(response.body.leads)).toBe(true);
    expect(Array.isArray(response.body.campaigns)).toBe(true);
    expect(response.body.waCounters).toEqual({ sent: 0, delivered: 0, replies: 0 });
  }, 10_000);
});
