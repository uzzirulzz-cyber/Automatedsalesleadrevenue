-- 0004_enterprise_control_plane.sql
-- Enterprise control plane: organizations, users, role membership, invitations,
-- audit trail, tenant-scoped application state, and the inbound provider event
-- ledger that makes payment webhooks idempotent under retries and reordering.
--
-- Additive only: no existing table is altered or dropped, so applying this to a
-- database that already holds workspace rows is safe for existing records.

CREATE TABLE IF NOT EXISTS orgs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  base_currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);

-- One role per user per organization. This is the tenant-isolation anchor:
-- every membership-scoped query joins through (org_id, user_id).
CREATE TABLE IF NOT EXISTS org_members (
  org_id TEXT NOT NULL REFERENCES orgs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id, org_id);

-- Invitation tokens are stored hashed; the plaintext is returned once at creation.
CREATE TABLE IF NOT EXISTS org_invitations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT,
  UNIQUE (org_id, email)
);

CREATE INDEX IF NOT EXISTS idx_org_invitations_open ON org_invitations(org_id, accepted_at, revoked_at);

-- Long-lived machine principals bound to a user, so bearer callers carry identity.
CREATE TABLE IF NOT EXISTS auth_principals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  label TEXT,
  credential_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_auth_principals_user ON auth_principals(user_id, revoked_at);

-- Durable audit trail. Permission changes, exports, payment actions and automation
-- approvals are all written here with the acting role, so authorization is reviewable.
CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id TEXT,
  actor_id TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  outcome TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_org_time ON audit_events(org_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_events(org_id, action, id DESC);

-- Tenant-scoped application document. One row per organization; an org can only
-- ever read or write its own row because every access is keyed by org_id.
CREATE TABLE IF NOT EXISTS tenant_states (
  org_id TEXT PRIMARY KEY REFERENCES orgs(id),
  state_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

-- Inbound provider events (payments, refunds). The unique key is per organization:
-- a replayed delivery hits the constraint and is recorded as a duplicate attempt
-- instead of creating a second revenue row. Out-of-order deliveries are resolved by
-- comparing occurred_at against the currently stored state.
CREATE TABLE IF NOT EXISTS provider_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  provider TEXT NOT NULL,
  event_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  outcome TEXT,
  payload_hash TEXT NOT NULL,
  error TEXT,
  UNIQUE (org_id, provider, external_id)
);

CREATE INDEX IF NOT EXISTS idx_provider_events_org_time ON provider_events(org_id, occurred_at DESC);

-- Retry visibility: outbound jobs (syncs, notifications) with attempt counters.
CREATE TABLE IF NOT EXISTS outbound_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbound_jobs_pending ON outbound_jobs(status, next_attempt_at);

-- Maps a checkout/quote reference to its organization so a provider webhook can be
-- attributed without the payload ever naming an org. Unique across providers: two
-- organizations can never share a reference.
CREATE TABLE IF NOT EXISTS payment_bindings (
  provider TEXT NOT NULL,
  reference TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  deal_id INTEGER NOT NULL,
  quote_id INTEGER,
  amount REAL NOT NULL,
  currency TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (provider, reference)
);

CREATE INDEX IF NOT EXISTS idx_payment_bindings_org ON payment_bindings(org_id, reference);

-- Bookkeeping for this migration set.
CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
