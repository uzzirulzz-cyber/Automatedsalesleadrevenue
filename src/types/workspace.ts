// src/types/workspace.ts — workspace settings and revenue point types
// Extracted from src/types.ts (Phase 1: module separation)

export interface WorkspaceSettings {
  organization: string;
  domain: string;
  plan: 'Enterprise Global' | 'Growth Scale' | 'Starter';
  baseCurrency: 'USD' | 'EUR' | 'PKR';
  twoFactorRequired: boolean;
  amlAutoScreening: boolean;
  baseLeadCount: number;
  baseVerifiedCount: number;
  baseQualifiedCount: number;
  baseActiveCampaigns: number;
  baseRevenue30d: number;
  leadGeneration?: {
    region: string;
    industry: string;
    maxResults: number;
    minimumScore: number;
    requireEmail: boolean;
    requireWhatsApp: boolean;
  };
}

export interface WorkspaceSettings {
  adsenseGa4?: {
    autoSyncEnabled: boolean;
    autoSyncIntervalMinutes: number;
    oauthScopes: string[];
    lastSyncAt?: string;
  };
}

export interface RevenuePoint {
  label: string;
  revenue: number;
  leads: number;
  expenses: number;
}
