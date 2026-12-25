-- Additive tenant-scoped qualification queue; independent of mutable legacy CRM state.
CREATE TABLE IF NOT EXISTS crm_opportunities (
  org_id TEXT NOT NULL REFERENCES orgs(id),
  id TEXT NOT NULL,
  platform TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  lane INTEGER NOT NULL CHECK (lane BETWEEN 0 AND 9),
  payload_json TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'queued' CHECK(stage IN ('queued','screened','ready','sent','won','settled')),
  assessment_json TEXT,
  last_cycle_day TEXT,
  stalled_cycles INTEGER NOT NULL DEFAULT 0,
  proposal_id TEXT,
  won_ref TEXT,
  payment_id INTEGER,
  settlement_json TEXT,
  owner_events_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(org_id,id),
  UNIQUE(org_id,platform,listing_id),
  UNIQUE(org_id,canonical_url),
  UNIQUE(org_id,platform,proposal_id),
  UNIQUE(org_id,payment_id)
);
CREATE INDEX IF NOT EXISTS idx_crm_opportunity_lane ON crm_opportunities(org_id,lane,stage,last_cycle_day);
