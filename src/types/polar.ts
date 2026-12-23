// src/types/polar.ts — Polar billing and subscription types
// Extracted from src/types.ts (Phase 1: module separation)

export interface PolarOrganization {
  id: string;
  name: string;
  slug: string;
  email: string | null;
  status: string;
  currency: string;
  createdAt: string;
  detailsSubmittedAt: string | null;
  source: 'api.polar.sh/v1/organizations';
}

export interface PolarProductPrice {
  id: string;
  amountType: string;
  priceAmount: number | null;
  priceCurrency: string;
  recurringInterval: string | null;
}

export interface PolarProduct {
  id: string;
  name: string;
  description: string | null;
  isRecurring: boolean;
  isArchived: boolean;
  organizationId: string;
  createdAt: string;
  prices: PolarProductPrice[];
  source: 'api.polar.sh/v1/products';
}

export interface PolarOrder {
  id: string;
  amount: number;
  currency: string;
  status: string;
  productId: string | null;
  customerEmail: string | null;
  createdAt: string;
  source: 'api.polar.sh/v1/orders';
}

export interface PolarOverview {
  configured: boolean;
  verifiedAt: string | null;
  sourceEndpoint: string;
  organizations: PolarOrganization[];
  products: PolarProduct[];
  orders: PolarOrder[];
  error?: string;
}
