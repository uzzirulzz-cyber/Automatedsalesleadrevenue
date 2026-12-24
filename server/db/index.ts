// server/db/index.ts — barrel re-export for backward compatibility
// Phase 1: server/db.ts was split into focused modules under this directory.
// The public API is unchanged; import from '../db.ts' still works.

// State / validation / defaults
export {
  INITIAL_MARKET_PRICES,
  isRecord,
  isEcosystemState,
  parseStoredState,
  createDefaultCommunicationState,
  createDefaultState,
  appendAudit,
} from './state.ts';

// Connection / load / save / reset
export { DATA_DIR, DB_FILE, loadDb, saveDb, resetDb, nowStamp } from './connection.ts';

// Wallet / trades
export { mutateWalletTransaction, mutateTrade } from './wallet.ts';

// Leads
export { mutateCreateLead, mutateUpdateLead, mutateDeleteLead } from './leads.ts';

// Campaigns
export { mutateCreateCampaign, mutateToggleCampaign } from './campaigns.ts';

// Messaging
export { mutateWhatsAppMessage } from './messaging.ts';

// Points
export { mutatePointsAction } from './points.ts';

// Multi-domain CRM integration (D1)
export {
  initDomainIntegrationTables,
  getDomainIntegrations,
  getDomainIntegration,
  createDomainIntegration,
  updateDomainIntegration,
  deleteDomainIntegration,
  verifyDomainSecret,
  ingestDomainEvent,
  getDomainEvents,
  recordDomainFailure,
  getDomainIntegrationFailures,
  getWorkerDomainDb,
} from './domain.ts';
