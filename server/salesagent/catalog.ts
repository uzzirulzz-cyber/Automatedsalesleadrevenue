// server/salesagent/catalog.ts — product catalog loading and lookup
// Extracted from server/salesagent.ts (Phase 1: module separation)

import type { Env, Product } from './types.ts';

let CATALOG: Product[] = [];
let catalogLoaded = false;

export async function loadCatalog(_env?: Env): Promise<Product[]> {
  if (catalogLoaded) return CATALOG;
  try {
    // Try to load from GitHub or use embedded fallback
    const response = await fetch(
      'https://raw.githubusercontent.com/playbeat-digital/catalog/main/catalog.json',
    );
    if (response.ok) {
      CATALOG = await response.json();
    } else {
      throw new Error('Failed to fetch catalog');
    }
  } catch {
    // Fallback embedded catalog (minimal)
    CATALOG = [
      {
        sku: 'PB-SVC-BW-CORP',
        name: 'Premium Corporate Business Website',
        category: 'Business Websites',
        tier: 'Basic',
        outcome:
          'A conversion-engineered authority website that turns executive brand trust into qualified inbound leads.',
        price: 1400,
        floor: 850,
        delivery: '10–14 Days',
        support: '30d defect fix',
        license: 'Cloud (Cloudflare/Vercel) — managed deploy',
      },
      {
        sku: 'PB-SVC-BW-CMS',
        name: 'Enterprise Company Website + Admin CMS',
        category: 'Business Websites',
        tier: 'Professional',
        outcome: 'A conversion-engineered authority website with full admin CMS for content control.',
        price: 2800,
        floor: 1700,
        delivery: '14–21 Days',
        support: '90d + config help',
        license: 'Cloud (Cloudflare/Vercel) — managed deploy',
      },
      {
        sku: 'PB-SVC-RE-PORTAL',
        name: 'Real Estate Listing Portal + Admin',
        category: 'Real Estate',
        tier: 'Enterprise',
        outcome: 'Complete listing portal with agent dashboards, lead capture, and CRM sync.',
        price: 5200,
        floor: 3200,
        delivery: '21–30 Days',
        support: 'SLA + priority',
        license: 'Cloud (Cloudflare/Vercel) — managed deploy',
      },
      {
        sku: 'PB-SVC-FIN-DASH',
        name: 'Fintech Dashboard + Compliance',
        category: 'Fintech',
        tier: 'Enterprise',
        outcome:
          'Regulatory-grade dashboard with KYC/AML screening, transaction monitoring, and audit trails.',
        price: 7900,
        floor: 4800,
        delivery: '30–45 Days',
        support: 'SLA + priority',
        license: 'Cloud (Cloudflare/Vercel) — managed deploy',
      },
    ];
  }
  catalogLoaded = true;
  return CATALOG;
}

export function getCatalog(): Product[] {
  return CATALOG;
}

export function bySku(sku: string): Product | undefined {
  return CATALOG.find((p) => p.sku === sku);
}

export { catalogLoaded };
