// server/prompts/migration.ts — D1 table initialization for AI prompt versioning.

import type { D1Db } from './types.ts';

export async function initPromptTables(db: D1Db) {
  const stmts = [
    `CREATE TABLE IF NOT EXISTS ai_prompts (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS ai_prompt_versions (
      id TEXT PRIMARY KEY,
      prompt_key TEXT NOT NULL,
      version INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      system_prompt TEXT,
      user_template TEXT,
      variables TEXT NOT NULL DEFAULT '[]',
      model TEXT NOT NULL,
      params TEXT NOT NULL DEFAULT '{}',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      eval_id TEXT,
      rollout_target TEXT,
      rollout_pct INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      FOREIGN KEY (prompt_key) REFERENCES ai_prompts(key)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ai_prompt_versions_key ON ai_prompt_versions(prompt_key, version)`,
    `CREATE INDEX IF NOT EXISTS idx_ai_prompt_versions_status ON ai_prompt_versions(prompt_key, status)`,
    `CREATE TABLE IF NOT EXISTS ai_prompt_evals (
      id TEXT PRIMARY KEY,
      prompt_key TEXT NOT NULL,
      version INTEGER NOT NULL,
      dataset_id TEXT NOT NULL,
      passed INTEGER NOT NULL DEFAULT 0,
      score REAL NOT NULL DEFAULT 0,
      details TEXT NOT NULL DEFAULT '{}',
      baseline_version INTEGER,
      delta_score REAL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS ai_prompt_rollouts (
      id TEXT PRIMARY KEY,
      prompt_key TEXT NOT NULL,
      version INTEGER NOT NULL,
      target TEXT NOT NULL,
      pct INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'paused',
      rolled_back_to INTEGER,
      reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ai_prompt_rollouts_target ON ai_prompt_rollouts(target)`,
  ];
  for (const sql of stmts) {
    await db.prepare(sql).run();
  }
}
