import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AV_ADMIN, AV_CONTACTS } from '../src/data/avatars.ts';
import {
  INITIAL_MARKETS,
  MEMBERSHIP_TIERS,
  computePortfolioTotalUsd,
  formatCurrencyPrice,
  formatMoney,
  resolveActiveTier,
} from '../src/data/markets.ts';
import { api } from '../src/lib/api.ts';

/**
 * App-shell composition tests for the PRODUCTION branch of server/app.ts.
 *
 * `getExpressApp` is a per-file singleton whose branch selection (prod static
 * dist vs dev vite middleware) is frozen at module load, so this file stubs
 * NODE_ENV=production BEFORE the first dynamic import of server.ts and builds
 * the app exactly once in beforeAll. The dev-mode counterpart lives in
 * tests/appShellDev.test.ts (vitest isolates test files, so each file gets a
 * fresh module registry).
 *
 * server.ts lines 25-28 (the top-level-await local entrypoint bootstrap) are
 * unreachable under vitest by design: the guard compares import.meta.url with
 * the process entrypoint URL, which never matches a test worker. They are
 * intentionally not exercised here.
 *
 * Hermetic: no network (all fetch stubbed), DATABASE_URL unset, env restored
 * in afterAll, and the total request count stays far below the 300 req / 15
 * min /api rate-limit budget.
 */

const distDir = path.resolve(process.cwd(), 'dist');

let createdDist = false;
let app: Express;
let serverModule: typeof import('../server.ts');
let distAssetFile = '';

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'production');
  // Deterministic ephemeral port for the startLocalServer listen test.
  vi.stubEnv('PORT', '41234');
  serverModule = await import('../server.ts');

  // The production catchall serves dist/index.html relative to process.cwd().
  // A real vite build output already exists in this repo; only synthesise (and
  // later remove) a dist when it is missing, so no repo artifacts remain.
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    createdDist = true;
    fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><head><title>app shell prod probe</title></head></html>',
    );
  }
  const distAssets = fs.readdirSync(path.join(distDir, 'assets')).filter((entry) => entry !== 'aistudio');
  distAssetFile = distAssets[0] ?? '';

  app = await serverModule.getExpressApp();
}, 60_000);

afterAll(() => {
  vi.unstubAllEnvs();
  if (createdDist) {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
});

describe('production app shell (server/app.ts prod branch)', () => {
  it('freezes production flags at module load and caches the app singleton', async () => {
    expect(serverModule.isProd).toBe(true);
    expect(typeof serverModule.getExpressApp).toBe('function');
    expect(serverModule.PORT).toBe(41234);
    await expect(serverModule.getExpressApp()).resolves.toBe(app);
  });

  it('serves the built SPA fallback for deep links from dist', async () => {
    const response = await request(app).get('/app-shell/prod/deep-link');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/html/);
    expect(response.text).toMatch(/<!doctype html/i);
  }, 15_000);

  it('serves static files from dist/assets via express.static', async () => {
    if (!distAssetFile) return; // synthesised dist has no assets
    const response = await request(app).get(`/assets/${distAssetFile}`);
    expect(response.status).toBe(200);
  }, 15_000);

  it('returns the JSON 404 boundary for unknown API routes', async () => {
    const response = await request(app).get('/api/nonexistent');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'API route not found.' });
  });

  it('forbids raw OAuth credential artifacts under /assets/aistudio', async () => {
    const response = await request(app).get('/assets/aistudio/client_secret.json');
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: 'Forbidden credential artifact path.' });
  });

  it('maps middleware errors to the generic production 500 envelope', async () => {
    // Malformed JSON bodies throw inside express.json and land on the central
    // error boundary. In production the message must be the generic one, never
    // the raw parser error.
    const response = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send('{bad json');

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('internal_error');
    expect(response.body.error.message).toBe('An unexpected server error occurred.');
    expect(JSON.stringify(response.body)).not.toMatch(/Unexpected token|bad json/i);
  });

  it('boots the local entrypoint server on the configured port', async () => {
    // Wrap app.listen so the test captures the listening handle and never
    // leaves a dangling socket behind once the file finishes.
    const originalListen = app.listen.bind(app) as (...args: unknown[]) => import('node:http').Server;
    let listening: import('node:http').Server | undefined;
    (app as unknown as { listen: unknown }).listen = (...listenArgs: unknown[]) => {
      const server = originalListen(...listenArgs);
      listening = server;
      return server;
    };

    try {
      const returned = await serverModule.startLocalServer();
      expect(returned).toBe(app);

      if (!listening?.listening) {
        await new Promise<void>((resolve, reject) => {
          listening!.once('error', reject);
          listening!.once('listening', () => resolve());
        });
      }

      const body = await new Promise<string>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port: serverModule.PORT, path: '/api/health' }, (res) => {
            let data = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
              data += chunk;
            });
            res.on('end', () => {
              expect(res.statusCode).toBe(200);
              resolve(data);
            });
          })
          .on('error', reject);
      });
      expect(JSON.parse(body).ok).toBe(true);
    } finally {
      (app as unknown as { listen: unknown }).listen = originalListen;
      listening?.closeAllConnections();
      await new Promise<void>((resolve) => {
        if (listening) listening.close(() => resolve());
        else resolve();
      });
    }
  }, 20_000);

  it('propagates and generates x-request-id through the request logger', async () => {
    const forwarded = await request(app).get('/api/health').set('x-request-id', 'app-shell-req-42');
    expect(forwarded.status).toBe(200);
    expect(forwarded.headers['x-request-id']).toBe('app-shell-req-42');
    expect(forwarded.body.ok).toBe(true);

    const generated = await request(app).get('/api/health');
    expect(generated.status).toBe(200);
    expect(generated.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });
});

describe('vercel entrypoint (api/index.ts)', () => {
  it('exports an async handler that delegates raw Node sockets to the express app', async () => {
    const { default: handler } = await import('../api/index.ts');
    expect(typeof handler).toBe('function');

    // Drive the handler through a real Node HTTP server exactly like the
    // Vercel Node runtime would, without stubbing anything.
    const server = http.createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    expect(address && typeof address === 'object').toBe(true);

    try {
      const body = await new Promise<string>((resolve, reject) => {
        http
          .get(
            {
              host: '127.0.0.1',
              port: (address as import('node:net').AddressInfo).port,
              path: '/api/health',
            },
            (res) => {
              let data = '';
              res.setEncoding('utf8');
              res.on('data', (chunk: string) => {
                data += chunk;
              });
              res.on('end', () => {
                expect(res.statusCode).toBe(200);
                resolve(data);
              });
            },
          )
          .on('error', reject);
      });
      const parsed = JSON.parse(body);
      expect(parsed.ok).toBe(true);
      expect(parsed.dbReady).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 20_000);
});

describe('market data module (src/data/markets.ts)', () => {
  it('exports the deterministic five-asset initial market table', () => {
    expect(Object.keys(INITIAL_MARKETS)).toEqual(['BTC', 'ETH', 'SOL', 'XRP', 'BNB']);
    for (const [symbol, asset] of Object.entries(INITIAL_MARKETS)) {
      expect(asset.symbol).toBe(symbol);
      expect(typeof asset.name).toBe('string');
      expect(asset.name.length).toBeGreaterThan(0);
      expect(asset.iconChar.length).toBe(1);
      expect(asset.color).toMatch(/^#[0-9A-F]{6}$/i);
      expect(asset.price).toBe(0);
      expect(asset.change24h).toBe(0);
      expect(asset.high24h).toBe(0);
      expect(asset.low24h).toBe(0);
      expect(asset.volumeLabel).toBe('Live Spot');
      expect(Array.isArray(asset.history)).toBe(true);
      expect(asset.history).toHaveLength(0);
    }
    // Structure is pure data: serialising and re-reading yields the same table.
    expect(JSON.parse(JSON.stringify(INITIAL_MARKETS))).toEqual(INITIAL_MARKETS);
  });

  it('formats money with fixed and clamped decimals', () => {
    expect(formatMoney(1234.5)).toBe('1,234.50');
    expect(formatMoney(1234.567)).toBe('1,234.57'); // maximumFractionDigits rounds
    expect(formatMoney(0.5, 3)).toBe('0.500');
    expect(formatMoney(5, 0)).toBe('5');
  });

  it('renders currency prices with an em dash guard and adaptive precision', () => {
    expect(formatCurrencyPrice(0)).toBe('—');
    expect(formatCurrencyPrice(-1)).toBe('—');
    expect(formatCurrencyPrice(Number.NaN)).toBe('—');
    expect(formatCurrencyPrice(Number.POSITIVE_INFINITY)).toBe('—');
    expect(formatCurrencyPrice(9.999)).toBe('$9.999'); // < 10 keeps three decimals
    expect(formatCurrencyPrice(10)).toBe('$10.00'); // >= 10 uses two decimals
  });

  it('computes the USD portfolio total from live market prices', () => {
    const markets = { ...INITIAL_MARKETS };
    markets.BTC = { ...markets.BTC, price: 100 };
    markets.ETH = { ...markets.ETH, price: 50 };
    markets.SOL = { ...markets.SOL, price: 25 };
    markets.XRP = { ...markets.XRP, price: 1 };
    markets.BNB = { ...markets.BNB, price: 10 };

    expect(computePortfolioTotalUsd(100, { BTC: 2, ETH: 1, USDT: 4 }, markets)).toBe(354);
    // Missing asset keys fall back to zero so the USD balance stands alone.
    expect(computePortfolioTotalUsd(75, {}, markets)).toBe(75);
  });

  it('declares ascending membership tiers and resolves active tiers', () => {
    expect(MEMBERSHIP_TIERS).toHaveLength(4);
    expect(MEMBERSHIP_TIERS.map((tier) => tier.minPts)).toEqual([0, 5000, 10000, 25000]);
    expect(MEMBERSHIP_TIERS.map((tier) => tier.multiplier)).toEqual([1.0, 1.2, 1.5, 2.0]);
    for (const tier of MEMBERSHIP_TIERS) {
      expect(typeof tier.name).toBe('string');
      expect(typeof tier.perk).toBe('string');
    }

    expect(resolveActiveTier(-5).name).toBe('Standard Tier');
    expect(resolveActiveTier(0).name).toBe('Standard Tier');
    expect(resolveActiveTier(4999).name).toBe('Standard Tier');
    expect(resolveActiveTier(5000).name).toBe('Silver Member');
    expect(resolveActiveTier(10000).name).toBe('Gold Member');
    expect(resolveActiveTier(25000).name).toBe('Platinum Executive');
    expect(resolveActiveTier(999999).name).toBe('Platinum Executive');
  });
});

describe('avatar data module (src/data/avatars.ts)', () => {
  it('exports a single admin avatar as an inline PNG data URL', () => {
    expect(AV_ADMIN).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
    expect(AV_ADMIN.length).toBeGreaterThan(1000);
  });

  it('exports five unique inline contact avatars, distinct from the admin one', () => {
    expect(Array.isArray(AV_CONTACTS)).toBe(true);
    expect(AV_CONTACTS).toHaveLength(5);
    for (const avatar of AV_CONTACTS) {
      expect(avatar).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
      expect(avatar.length).toBeGreaterThan(500);
      expect(avatar).not.toBe(AV_ADMIN);
    }
    expect(new Set(AV_CONTACTS).size).toBe(5);
  });
});

describe('frontend api client (src/lib/api.ts)', () => {
  interface CapturedCall {
    url: string;
    method: string;
    headers: Record<string, string>;
    bodyText?: string;
    credentials?: string;
  }

  interface FetchOverride {
    status: number;
    body?: unknown;
    raw?: string;
  }

  let calls: CapturedCall[];
  let overrides: Map<string, FetchOverride>;

  const fetchStub = vi.fn(
    async (
      input: unknown,
      init?: { method?: string; headers?: unknown; body?: unknown; credentials?: string },
    ) => {
      const url = String(input);
      calls.push({
        url,
        method: String(init?.method ?? 'GET'),
        headers: { ...((init?.headers ?? {}) as Record<string, string>) },
        bodyText: typeof init?.body === 'string' ? init.body : undefined,
        credentials: init?.credentials,
      });
      const override = overrides.get(url);
      const text = override?.raw ?? JSON.stringify(override?.body ?? { ok: true, stubbed: true });
      return new Response(text, {
        status: override?.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  );

  beforeEach(() => {
    calls = [];
    overrides = new Map();
    vi.stubGlobal('fetch', fetchStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends every api method through the shared credentialed JSON transport', async () => {
    const args: Record<string, unknown[]> = {
      getGoogleAuthUrl: ['gcp'],
      getCloudflareOverview: ['example.com'],
      getCommunicationHistory: ['lead', 42],
      queryStorefrontCatalog: [
        { q: 'widget', category: 'hardware', maxPriceUsd: 99.5, limit: 10, offset: 0 },
      ],
      getCommunicationMessages: [{ channel: 'whatsapp', direction: 'in' }],
      updateLead: [7, { stage: 'Qualified' }],
      deleteLead: [9],
      toggleCampaign: [3],
      revokeSession: ['sess-1'],
      testCommunicationProvider: ['twilio'],
      getCommunicationConversation: ['conv-1'],
      sendConversationMessage: [
        { conversationId: 'conv-1', channel: 'whatsapp', providerId: 'twilio', to: '+15550001', body: 'hi' },
      ],
      deleteCloudflareDns: ['zone-1', 'rec-1'],
      toggleAutomation: ['leadscore'],
      scoreLeadWithAi: [5],
      draftWhatsAppReply: [9],
      sendWhatsApp: [424242, 'hello'],
      setActiveChat: [424242],
      walletTransaction: [{ kind: 'deposit', amount: 10, destination: 'Treasury' }],
      executeTrade: [{ side: 'buy', symbol: 'BTC', quantity: 1, unitPrice: 100 }],
      createLead: [{ name: 'Ada', email: 'ada@example.com' }],
      createCampaign: [{ name: 'C', industry: 'Fintech', region: 'EU' }],
      createCloudflareDns: [
        { zoneId: 'zone-1', type: 'A', name: 'a.example.com', content: '1.2.3.4', proxied: true },
      ],
      ensureCloudflareZone: ['example.com'],
      purgeCloudflareCache: ['zone-1'],
      createR2Bucket: ['bucket-1'],
      listR2Objects: ['bucket-1'],
      snapshotToR2: ['bucket-1'],
      createPolarProduct: [{ organizationId: 'org-1', name: 'Prod', priceUsdCents: 100 }],
      createPolarCheckout: [{ productId: 'prod-1', customerEmail: 'a@example.com' }],
      testQatomCatalogSearch: [{ query: 'tv', kind: 'livetv', limit: 5 }],
      submitQatomFeedback: [{ message: 'Great', rating: 5 }],
      sendMetaCapiEvent: [{ eventName: 'Purchase', value: 10 }],
      sendMetaWhatsAppMessage: [{ to: '+15550001', body: 'hello' }],
      sendCommunicationMessage: [{ channel: 'whatsapp', providerId: 'twilio', to: '+15550001', body: 'hi' }],
      getAdsenseAccounts: [],
      getAdsenseSites: ['acct-1'],
      getAdsenseReport: [{ accountId: 'acct-1', startDate: '2026-01-01', endDate: '2026-01-31' }],
      getGa4Properties: [],
      runGa4Report: [{ propertyId: '123456', startDate: '2026-01-01', endDate: '2026-01-31' }],
      getAdsenseGa4Mappings: [],
      saveAdsenseGa4Mapping: [{ domain: 'example.com', sourceId: 'example-com' }],
      createAdsenseSite: [{ accountId: 'acct-1', domain: 'example.com' }],
      syncAdsenseGa4: [],
    };

    const keys = Object.keys(api);
    expect(keys.length).toBeGreaterThan(50);
    for (const key of keys) {
      await (api as unknown as Record<string, (...a: unknown[]) => unknown>)[key](...(args[key] ?? []));
    }
    expect(calls).toHaveLength(keys.length);
    expect(calls.every((call) => call.credentials === 'include')).toBe(true);
    expect(calls.every((call) => call.headers['Content-Type'] === 'application/json')).toBe(true);

    const find = (url: string) => calls.find((call) => call.url === url);
    expect(find('/api/health')?.method).toBe('GET');
    expect(find('/api/state')?.method).toBe('GET');
    expect(find('/api/markets')?.method).toBe('GET');
    expect(find('/api/wallet/transaction')?.method).toBe('POST');
    expect(find('/api/wallet/transaction')?.bodyText).toBe(
      JSON.stringify({ kind: 'deposit', amount: 10, destination: 'Treasury' }),
    );
    expect(find('/api/leads/7')?.method).toBe('PATCH');
    expect(find('/api/leads/9')?.method).toBe('DELETE');
    expect(find('/api/leads/enrich-all')?.method).toBe('POST');
    expect(find('/api/trade')?.bodyText).toBe(
      JSON.stringify({ side: 'buy', symbol: 'BTC', quantity: 1, unitPrice: 100 }),
    );
    expect(find('/api/cloudflare/dns/zone-1/rec-1')?.method).toBe('DELETE');
    expect(find('/api/cloudflare/overview?domain=example.com')).toBeTruthy();
    expect(find('/api/auth/url?scopeMode=gcp')).toBeTruthy();
    const siteCall = calls.find((c) => c.url === '/api/adsense/accounts/acct-1/sites' && c.method === 'POST');
    expect(siteCall).toBeTruthy();
    expect(siteCall?.bodyText).toBe(JSON.stringify({ domain: 'example.com' }));
    expect(find('/api/communications/history/lead/42')).toBeTruthy();
    expect(
      find('/api/storefront/catalog?q=widget&category=hardware&maxPriceUsd=99.5&limit=10&offset=0'),
    ).toBeTruthy();
  });

  it('omits disabled query params for catalog searches and message filters', async () => {
    await api.queryStorefrontCatalog({ category: 'all', maxPriceUsd: 0 });
    expect(calls[0].url).toBe('/api/storefront/catalog?'); // q, category, price all skipped

    await api.getCommunicationMessages();
    expect(calls[1].url).toBe('/api/communications/messages');

    await api.getCloudflareOverview();
    expect(calls[2].url).toBe('/api/cloudflare/overview');

    await api.getGoogleAuthUrl();
    expect(calls[3].url).toBe('/api/auth/url?scopeMode=identity');
  });

  it('maps provider diagnostic envelopes to Meta-coded Error messages', async () => {
    overrides.set('/api/notifications/read-all', {
      status: 400,
      body: { error: { code: 190, subcode: 2446073, message: 'Token is invalid' } },
    });
    await expect(api.markAllNotificationsRead()).rejects.toThrow('Token is invalid (Meta 190/2446073)');

    overrides.set('/api/auth/status', {
      status: 403,
      body: { error: { code: 100, message: 'Permissions error' } },
    });
    await expect(api.getGoogleAuthStatus()).rejects.toThrow('Permissions error (Meta 100)');

    // Diagnostic with a code but no message falls back to the bare status text.
    overrides.set('/api/auth/url?scopeMode=identity', {
      status: 502,
      body: { error: { code: 190 } },
    });
    await expect(api.getGoogleAuthUrl()).rejects.toThrow('Request failed (502)');

    // Plain string errors are surfaced verbatim with no code suffix.
    overrides.set('/api/reset', { status: 500, body: { error: 'Demo reset exploded' } });
    await expect(api.resetDemo()).rejects.toThrow('Demo reset exploded');

    // Non-JSON error bodies degrade to the bare status text.
    overrides.set('/api/polar/overview', { status: 503, raw: 'gateway is down' });
    await expect(api.getPolarOverview()).rejects.toThrow('Request failed (503)');
  });

  it('attaches the raw response payload to thrown transport errors', async () => {
    const payload = { error: { code: 190, message: 'Nope' } };
    overrides.set('/api/polar/overview', { status: 400, body: payload });
    try {
      await api.getPolarOverview();
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error & { data?: unknown }).data).toEqual(payload);
    }
  });

  it('tolerates non-JSON success bodies by resolving an empty object', async () => {
    overrides.set('/api/health', { status: 200, raw: '<html>not json</html>' });
    await expect(api.getHealth()).resolves.toEqual({});
  });
});
