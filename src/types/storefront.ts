// src/types/storefront.ts — storefront catalog and product types
// Extracted from src/types.ts (Phase 1: module separation)

export interface StorefrontDigitalProduct {
  sku: string;
  publicCode: string;
  name: string;
  category: string;
  platform: string;
  region: string;
  priceUsd: number;
  originalPriceUsd: number;
  pricePkr: number;
  discountPercent: number;
  stockCount: number;
  stockStatus: string;
  deliveryType: string;
  productUrl: string;
  imageUrl: string;
  description: string;
  featured: boolean;
  supplierVerified: boolean;
  source: string;
}

export interface StorefrontBusinessService {
  id: string;
  sku: string;
  category: string;
  name: string;
  shortDescription: string;
  recommendedPkr: number;
  optionalUsd: number;
  packageLevel: string;
  deliveryTime: string;
  deliverables: string[];
  featured: boolean;
  source: string;
}

export interface StorefrontLiveTvChannel {
  id: string;
  name: string;
  category: string;
  country: string;
  language: string;
  quality: string;
  streamType: string;
  streamUrl: string;
  nowPlaying: string;
  tagline: string;
  isLive: boolean;
  source: string;
}

export interface StorefrontOverview {
  verifiedAt: string;
  github: {
    configured: boolean;
    verified: boolean;
    repo: string;
    branch: string;
    defaultBranch: string | null;
    latestCommitSha: string | null;
    latestCommitMessage: string | null;
    pushedAt: string | null;
    error?: string;
  };
  cloudflareKv: {
    configured: boolean;
    verified: boolean;
    namespaceId: string;
    lastPublishedSyncAt: string | null;
  };
  counts: {
    digitalProducts: number;
    businessServices: number;
    liveTvChannels: number;
    categories: string[];
  };
  businessServices: StorefrontBusinessService[];
  liveTvChannels: StorefrontLiveTvChannel[];
  featuredDigitalProducts: StorefrontDigitalProduct[];
}

export interface StorefrontCatalogResponse {
  total: number;
  limit: number;
  offset: number;
  items: StorefrontDigitalProduct[];
  verifiedAt: string;
}
