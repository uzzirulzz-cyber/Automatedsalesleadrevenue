// src/types/qatom.ts — Qatom marketplace and seller endpoint types
// Extracted from src/types.ts (Phase 1: module separation)

export interface QatomMarketplaceItem {
  id: number;
  name: string;
  description: string;
  price: number;
  provider: string;
  serviceMethod: string;
  commodityId: number | null;
  active: boolean;
  featured: boolean;
  source: 'pay.m.todaq.net/v4/catalog/items';
}

export interface QatomSellerEndpointSpec {
  id: string;
  name: string;
  toolName: string;
  priceUsdTdn: string;
  paid: boolean;
  method: 'GET' | 'POST';
  endpointPath: string;
  fullEndpointUrl: string;
  requiresFulfilmentHeader: boolean;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface QatomOverview {
  verifiedAt: string;
  apiBase: string;
  mcpUrl: string;
  portalUrl: string;
  llmsTxtUrl: string;
  keyConfigured: boolean;
  keyHashPrefix: string | null;
  oauthClientConfigured: boolean;
  oidcReachable: boolean;
  mcpReachable: boolean;
  oidcIssuer: string | null;
  accountInfo: {
    id: string;
    name: string;
    businessName: string | null;
    plan: string | null;
    revenueUsdTdn: number | null;
    twinsCount: number;
  } | null;
  marketplaceItems: QatomMarketplaceItem[];
  sellerBlueprint: QatomSellerEndpointSpec[];
  error?: string;
}
