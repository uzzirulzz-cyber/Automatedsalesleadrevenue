// tests/qatom/core.test.ts — Qatom agentic-commerce client core, extracted
// verbatim from tests/qatomStorefront.test.ts: verifyQatomFulfilmentBearer,
// buildQatomSellerBlueprint, generateQatomLlmsTxt. Shared setup/mocks live in
// tests/qatom/helpers.ts.
import { describe, expect, it, vi } from 'vitest';
import {
  KV_URL,
  badRes,
  clearQatomEnv,
  clearStorefrontEnv,
  okJson,
  rawCatalog,
  registerSharedAfterEach,
  sha256Hex,
  stubFetch,
} from './helpers.ts';

registerSharedAfterEach();

// ---------------------------------------------------------------------------
// QATOM: verifyQatomFulfilmentBearer
// ---------------------------------------------------------------------------
describe('verifyQatomFulfilmentBearer', () => {
  const load = async () => {
    vi.resetModules();
    return import('../../server/qatom.ts');
  };

  it('rejects when no key secret is configured at all', async () => {
    clearQatomEnv();
    const qatom = await load();
    const result = qatom.verifyQatomFulfilmentBearer('Bearer anything');
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('QATOM_API_KEY / QATOM_FULFILMENT_TOKEN is not configured');
  });

  it('rejects a missing, empty, or non-Bearer Authorization header', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_API_KEY', 'unit-key');
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer(undefined)).toEqual({
      ok: false,
      reason: 'Missing Authorization: Bearer token header.',
    });
    expect(qatom.verifyQatomFulfilmentBearer('')).toEqual({
      ok: false,
      reason: 'Missing Authorization: Bearer token header.',
    });
    expect(qatom.verifyQatomFulfilmentBearer('   ').ok).toBe(false);
    expect(qatom.verifyQatomFulfilmentBearer('Token abc').ok).toBe(false);
    expect(qatom.verifyQatomFulfilmentBearer('bearerx y').ok).toBe(false);
    // "Bearer " + trailing whitespace is trimmed before the scheme check, so it
    // reports as a missing header rather than an empty token.
    expect(qatom.verifyQatomFulfilmentBearer('Bearer    ')).toEqual({
      ok: false,
      reason: 'Missing Authorization: Bearer token header.',
    });
  });

  it('accepts the exact QATOM_API_KEY with a case-insensitive scheme', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_API_KEY', 'unit-key');
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer('Bearer unit-key')).toEqual({ ok: true });
    expect(qatom.verifyQatomFulfilmentBearer('bearer unit-key')).toEqual({ ok: true });
    expect(qatom.verifyQatomFulfilmentBearer('  Bearer   unit-key  ')).toEqual({ ok: true });
  });

  it('rejects a wrong or differently-cased token (sha256 digest, case-sensitive)', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_API_KEY', 'unit-key');
    const qatom = await load();
    const wrong = qatom.verifyQatomFulfilmentBearer('Bearer wrong-key');
    expect(wrong).toEqual({ ok: false, reason: 'Bearer token does not match Qatom fulfilment key digest.' });
    expect(qatom.verifyQatomFulfilmentBearer('Bearer Unit-Key').ok).toBe(false); // case-sensitive
    // Presenting the digest itself must not authenticate.
    expect(qatom.verifyQatomFulfilmentBearer(`Bearer ${sha256Hex('unit-key')}`).ok).toBe(false);
  });

  it('trims QATOM_FULFILMENT_TOKEN and prefers it over QATOM_API_KEY', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_FULFILMENT_TOKEN', '  fulfil-secret  ');
    vi.stubEnv('QATOM_API_KEY', 'api-secret');
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer('Bearer fulfil-secret').ok).toBe(true);
    expect(qatom.verifyQatomFulfilmentBearer('Bearer api-secret').ok).toBe(false);
  });

  it('accepts a pre-hashed QATOM_KEY_HASH (upper-case env is lower-cased)', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_KEY_HASH', sha256Hex('hash-secret').toUpperCase());
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer('Bearer hash-secret').ok).toBe(true);
    expect(qatom.verifyQatomFulfilmentBearer('Bearer other').ok).toBe(false);
  });

  it('still accepts the raw API key when QATOM_KEY_HASH points elsewhere', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_KEY_HASH', sha256Hex('hash-secret'));
    vi.stubEnv('QATOM_API_KEY', 'api-secret');
    const qatom = await load();
    // First comparison (digest vs keyHash) fails, the apiKey fallback comparison succeeds.
    expect(qatom.verifyQatomFulfilmentBearer('Bearer api-secret').ok).toBe(true);
    expect(qatom.verifyQatomFulfilmentBearer('Bearer hash-secret').ok).toBe(true);
  });

  it('keyHash alone does not authenticate an unrelated raw key', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_KEY_HASH', sha256Hex('hash-secret'));
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer('Bearer api-secret').ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// QATOM: buildQatomSellerBlueprint
// ---------------------------------------------------------------------------
describe('buildQatomSellerBlueprint', () => {
  it('returns the four seller endpoints with the trailing-slash-stripped base', async () => {
    clearQatomEnv();
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');
    const blueprint = qatom.buildQatomSellerBlueprint('https://playbeat.digital///');
    expect(blueprint).toHaveLength(4);
    expect(blueprint.map((spec) => spec.id)).toEqual([
      'pb-qatom-catalog-search',
      'pb-qatom-service-quote',
      'pb-qatom-order-verify',
      'pb-qatom-feedback',
    ]);
    expect(blueprint.map((spec) => spec.toolName)).toEqual([
      'playbeat_verified_digital_catalog_search',
      'playbeat_enterprise_digital_service_quote',
      'playbeat_verified_sku_stock_and_price_check',
      'playbeat_customer_feedback',
    ]);
    expect(blueprint.map((spec) => spec.fullEndpointUrl)).toEqual([
      'https://playbeat.digital/api/qatom/catalog-search',
      'https://playbeat.digital/api/qatom/fulfil/service-quote',
      'https://playbeat.digital/api/qatom/fulfil/sku-verify',
      'https://playbeat.digital/api/qatom/feedback',
    ]);
    expect(blueprint.map((spec) => spec.paid)).toEqual([false, true, true, false]);
    expect(blueprint.map((spec) => spec.priceUsdTdn)).toEqual(['0', '0.500', '0.100', '0']);
    expect(blueprint.map((spec) => spec.requiresFulfilmentHeader)).toEqual([false, true, true, false]);
    expect(blueprint.every((spec) => spec.method === 'POST')).toBe(true);
    expect(blueprint[1].inputSchema).toHaveProperty('required', ['sku']);
    expect(blueprint[3].inputSchema).toHaveProperty('required', ['message']);
  });
});

// ---------------------------------------------------------------------------
// QATOM: generateQatomLlmsTxt
// ---------------------------------------------------------------------------
describe('generateQatomLlmsTxt', () => {
  it('embeds the app URL, catalog counts, and all four tool sections', async () => {
    clearQatomEnv();
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    const fetchMock = stubFetch((url: string) => (url === KV_URL ? okJson(rawCatalog) : badRes(404)));
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');

    const txt = await qatom.generateQatomLlmsTxt('https://playbeat.digital///');
    expect(txt).toContain('# PLAYBEAT DIGITAL PRIVATE LIMITED — Qatom Agentic Storefront');
    expect(txt).toContain('MCP Master: https://mcp.m.todaq.net');
    expect(txt).toContain(
      'Verified Catalog Depth: 3 digital SKUs, 2 enterprise services, 2 live broadcast channels.',
    );
    expect(txt).toContain('https://playbeat.digital/api/qatom/catalog-search');
    expect(txt).toContain('https://playbeat.digital/llms.txt');
    expect(txt).toContain('### PlayBeat Verified Digital Catalog Search (Free)');
    expect(txt).toContain('### PlayBeat Enterprise Digital Service Quote (0.500 USD-TDN)');
    expect(txt).toContain('### PlayBeat Verified SKU Stock & Price Check (0.100 USD-TDN)');
    expect(txt).toContain('### PlayBeat Customer Feedback (Free)');
    expect(txt).toContain('Authorization: Bearer <QATOM_FULFILMENT_TOKEN>');
    expect(txt).toContain('playbeat_verified_digital_catalog_search');
    expect(txt.match(/### /g)).toHaveLength(4);
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the KV read
  });

  it('falls back to the live-sync depth line when the catalog loader rejects', async () => {
    clearQatomEnv();
    clearStorefrontEnv();
    vi.doMock('../../server/storefront.ts', () => ({
      loadVerifiedStorefrontCatalog: vi.fn(async () => {
        throw new Error('catalog backend down');
      }),
    }));
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');

    const txt = await qatom.generateQatomLlmsTxt('https://playbeat.digital');
    expect(txt).toContain('Verified Catalog Depth: Live sync via Cloudflare KV & GitHub store repository.');
    expect(txt).not.toContain('digital SKUs, ');
  });

  it('defaults the base URL to APP_URL and reports zero counts when unconfigured', async () => {
    clearQatomEnv();
    clearStorefrontEnv();
    vi.stubEnv('APP_URL', 'https://unit-app.example/');
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');

    const txt = await qatom.generateQatomLlmsTxt();
    expect(txt).toContain('https://unit-app.example/api/qatom/feedback');
    expect(txt).toContain(
      'Verified Catalog Depth: 0 digital SKUs, 0 enterprise services, 0 live broadcast channels.',
    );
  });
});
