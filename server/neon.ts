import { neon } from '@neondatabase/serverless';
import type { EcosystemState } from '../src/types.ts';

// Env is read lazily (not at module load) so that a stray DATABASE_URL in the
// host environment cannot poison the process before dotenv runs, and so tests
// can control the value per-run.
let sql: ReturnType<typeof neon> | null = null;
let sqlUrl: string | null = null;

function databaseUrl(): string | null {
  const url = process.env.DATABASE_URL;
  if (!url || !url.startsWith('postgres')) return null;
  return url;
}

function getSql() {
  const url = databaseUrl();
  if (!url) return null;
  if (!sql || sqlUrl !== url) {
    sql = neon(url);
    sqlUrl = url;
  }
  return sql;
}

export function isNeonConfigured(): boolean {
  return Boolean(databaseUrl());
}

export async function initNeonDb(): Promise<void> {
  const s = getSql();
  if (!s) return;
  await s`
    CREATE TABLE IF NOT EXISTS ecosystem_state (
      id TEXT PRIMARY KEY,
      state JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
}

export async function loadNeonState(): Promise<EcosystemState | null> {
  const s = getSql();
  if (!s) return null;
  await initNeonDb();
  const rows = (await s`SELECT state FROM ecosystem_state WHERE id = 'workspace' LIMIT 1`) as Array<{
    state: EcosystemState;
  }>;
  if (!rows || rows.length === 0) return null;
  return rows[0].state;
}

export async function saveNeonState(state: EcosystemState): Promise<void> {
  const s = getSql();
  if (!s) return;
  await initNeonDb();
  await s`
    INSERT INTO ecosystem_state (id, state, updated_at)
    VALUES ('workspace', ${JSON.stringify(state)}::jsonb, NOW())
    ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, updated_at = NOW()
  `;
}
