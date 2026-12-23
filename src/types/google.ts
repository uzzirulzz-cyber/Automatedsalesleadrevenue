// src/types/google.ts — Google Auth and GCP overview types
// Extracted from src/types.ts (Phase 1: module separation)

export interface GoogleAuthStatus {
  configured: boolean;
  connected: boolean;
  redirectUri: string;
  alternateRedirectUris?: string[];
  clientId?: string | null;
  projectId?: string;
  grantedScopes?: string[];
  hasCloudScope?: boolean;
  user: {
    email: string;
    name: string;
    picture?: string;
  } | null;
}

export interface GcpOverview {
  verifiedAt: string;
  projectId: string;
  apiKeyConfigured: boolean;
  apiKeyHashPrefix: string | null;
  oauthConfigured: boolean;
  oauthClientId: string | null;
  oauthConnected: boolean;
  hasCloudScope: boolean;
  configuredApisCount: number;
  restrictedApisCatalog: Array<{
    serviceName: string;
    label: string;
    category: 'Data & BigQuery' | 'Observability' | 'Storage & SQL' | 'AI, AdSense & Platform';
  }>;
  enabledServices: Array<{
    name: string;
    title: string;
    state: string;
  }>;
  storageBuckets: Array<{
    id: string;
    name: string;
    location: string;
    storageClass: string;
  }>;
  bigQueryDatasets: Array<{
    id: string;
    datasetId: string;
    location: string;
  }>;
  recentLogs: Array<{
    timestamp: string;
    severity: string;
    logName: string;
    summary: string;
  }>;
  errors: string[];
}
