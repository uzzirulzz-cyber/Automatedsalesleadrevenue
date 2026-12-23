// server/salesagent/migrations.ts — D1 table initialization for sales agent
// Extracted from server/salesagent.ts (Phase 1: module separation)

import type { Env } from './types.ts';
import { loadCatalog } from './catalog.ts';

export async function initSalesAgentTables(env: Env) {
  await loadCatalog();
  const stmts = [
    `CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY, business TEXT NOT NULL, industry TEXT, country TEXT, website TEXT, channel TEXT,
      email TEXT, decision_name TEXT, decision_role TEXT, primary_sku TEXT, score INTEGER DEFAULT 0,
      score_detail TEXT, stage TEXT DEFAULT 'New prospect', do_not_contact INTEGER DEFAULT 0,
      observation TEXT, observation_verified INTEGER DEFAULT 0, source_urls TEXT,
      expected_value REAL DEFAULT 0, last_contacted TEXT, last_replied TEXT, next_follow_up TEXT,
      notes TEXT, created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads(stage, score DESC)`,
    `CREATE TABLE IF NOT EXISTS outreach (
      id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, kind TEXT NOT NULL, channel TEXT, subject TEXT, body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft', confirm_level INTEGER DEFAULT 0,
      provider_ref TEXT, error TEXT, created_at TEXT NOT NULL, approved_at TEXT, sent_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_outreach_status ON outreach(status)`,
    `CREATE TABLE IF NOT EXISTS replies (
      id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, received_at TEXT NOT NULL, summary TEXT,
      interest TEXT DEFAULT 'unknown', handled INTEGER DEFAULT 0, confirm_level INTEGER DEFAULT 2
    )`,
    `CREATE TABLE IF NOT EXISTS quotes (
      id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, sku TEXT NOT NULL,
      list_price REAL, discount_pct REAL DEFAULT 0, price REAL NOT NULL, floor REAL NOT NULL,
      override_ref TEXT, reference TEXT UNIQUE, status TEXT DEFAULT 'issued',
      created_at TEXT NOT NULL, sent_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY, quote_id TEXT NOT NULL, reference TEXT NOT NULL, txid TEXT UNIQUE,
      network TEXT DEFAULT 'TRON-TRC20', amount_expected REAL NOT NULL, amount_onchain REAL,
      status TEXT DEFAULT 'pending', confirm_level INTEGER DEFAULT 0,
      detail TEXT, created_at TEXT NOT NULL, checked_at TEXT, verified_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS sales (
      id TEXT PRIMARY KEY, lead_id TEXT, quote_id TEXT, payment_id TEXT UNIQUE,
      sku TEXT, amount REAL, txid TEXT, registered_at TEXT NOT NULL,
      delivery_status TEXT DEFAULT 'started', delivered_at TEXT, owner_confirmed_delivery INTEGER DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, day TEXT NOT NULL, type TEXT NOT NULL, ref TEXT,
      confirm_level INTEGER DEFAULT 1, detail TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_events_day ON events(day, type)`,
    `CREATE TABLE IF NOT EXISTS reports (
      day TEXT PRIMARY KEY, markdown TEXT, json TEXT, created_at TEXT
    )`,
  ];
  for (const sql of stmts) {
    await env.DB.prepare(sql).run();
  }
}
