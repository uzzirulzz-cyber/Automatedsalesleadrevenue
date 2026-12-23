-- Multi-domain CRM integration registry and event store.
-- These tables are also created on-the-fly by initDomainIntegrationTables(env)
-- so production D1 does not depend on a separate migration step, but this file
-- documents the intended schema for manual review/application.

CREATE TABLE IF NOT EXISTS crm_domain_integrations (
  id TEXT PRIMARY KEY,
  source_id TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  business_identity TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  permitted_event_types TEXT NOT NULL DEFAULT '[]',
  secret_hash TEXT,
  health_status TEXT NOT NULL DEFAULT 'pending',
  last_successful_event TEXT,
  lead_count INTEGER NOT NULL DEFAULT 0,
  customer_count INTEGER NOT NULL DEFAULT 0,
  order_count INTEGER NOT NULL DEFAULT 0,
  attributed_revenue REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_domain_integrations_source ON crm_domain_integrations(source_id);
CREATE INDEX IF NOT EXISTS idx_domain_integrations_health ON crm_domain_integrations(health_status);

CREATE TABLE IF NOT EXISTS crm_integration_events (
  id TEXT PRIMARY KEY,
  event_id TEXT UNIQUE NOT NULL,
  event_type TEXT NOT NULL,
  source_domain TEXT NOT NULL,
  source_site TEXT,
  occurred_at TEXT NOT NULL,
  customer_id TEXT,
  lead_id TEXT,
  payload TEXT NOT NULL,
  received_at TEXT NOT NULL,
  processed INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_integration_events_source ON crm_integration_events(source_domain, received_at);
CREATE INDEX IF NOT EXISTS idx_integration_events_type ON crm_integration_events(event_type);
CREATE INDEX IF NOT EXISTS idx_integration_events_event_id ON crm_integration_events(event_id);

CREATE TABLE IF NOT EXISTS crm_integration_failures (
  id TEXT PRIMARY KEY,
  event_id TEXT,
  source_domain TEXT NOT NULL,
  event_type TEXT,
  error TEXT NOT NULL,
  received_at TEXT NOT NULL,
  retried INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_integration_failures_source ON crm_integration_failures(source_domain, received_at);
