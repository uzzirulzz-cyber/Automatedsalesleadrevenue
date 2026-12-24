// server/db/connection.ts — database connection, load/save/reset
// Extracted from server/db.ts (Phase 1: module separation)

// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../cloudflare-runtime.d.ts" />
import fs from 'fs';
import path from 'path';
import type { EcosystemState } from '../../src/types.ts';
import { isNeonConfigured, loadNeonState, saveNeonState } from '../neon.ts';
import { isMongoConfigured, loadMongoState, saveMongoState } from '../mongo.ts';
import { createDefaultState, isRecord, parseStoredState } from './state.ts';

const DATA_DIR = process.env.PLAYBEAT_DATA_DIR
  ? path.resolve(process.env.PLAYBEAT_DATA_DIR)
  : process.env.VERCEL
    ? path.join('/tmp', 'playbeat-data')
    : path.resolve(process.cwd(), '.data');
const DB_FILE = path.join(DATA_DIR, 'playbeat-db.json');

export { DATA_DIR, DB_FILE };

function ensureDbDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

async function getWorkerDb(): Promise<D1DatabaseLike | null> {
  try {
    const { env } = await import('cloudflare:workers');
    return env?.DB ?? null;
  } catch {
    return null;
  }
}

export async function loadDb(): Promise<EcosystemState> {
  // D1 is the configured store in Cloudflare Worker mode — consistent with
  // the health check, which queries D1 directly via ctx.salesEnv.DB.
  // Check D1 first so the health check and state loading always agree.
  const workerDb = await getWorkerDb();
  if (workerDb) {
    const row = await withTimeout(
      workerDb
        .prepare('SELECT state FROM ecosystem_state WHERE id = ?')
        .bind('workspace')
        .first<{ state: string }>(),
      10_000,
      'Cloudflare D1 query timed out (10s).',
    );
    if (row?.state) {
      return parseStoredState(row.state, 'Cloudflare D1 workspace state');
    }
    const initial = createDefaultState();
    await saveDb(initial);
    return initial;
  }

  // MongoDB Atlas is the central source of truth (non-Worker environments).
  if (isMongoConfigured()) {
    const mongoState = await withTimeout(
      loadMongoState(),
      10_000,
      'MongoDB connection timed out (10s). Check MONGODB_URI and connectivity.',
    );
    if (mongoState) return mongoState;
    const initial = createDefaultState();
    await saveMongoState(initial);
    return initial;
  }

  // Neon Postgres is the central source of truth (non-Worker environments).
  if (isNeonConfigured()) {
    const neonState = await withTimeout(
      loadNeonState(),
      10_000,
      'Neon connection timed out (10s). Check DATABASE_URL and connectivity.',
    );
    if (neonState) return neonState;
    const initial = createDefaultState();
    await saveNeonState(initial);
    return initial;
  }

  ensureDbDir();
  let raw: string;
  try {
    raw = fs.readFileSync(DB_FILE, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      const initial = createDefaultState();
      await saveDb(initial);
      return initial;
    }
    throw error;
  }
  return parseStoredState(raw, `Workspace state file ${DB_FILE}`);
}

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function saveDb(state: EcosystemState): Promise<EcosystemState> {
  // D1 is the configured store in Cloudflare Worker mode — consistent with
  // the health check, which queries D1 directly via ctx.salesEnv.DB.
  const workerDb = await getWorkerDb();
  if (workerDb) {
    await withTimeout(
      workerDb
        .prepare(
          `INSERT INTO ecosystem_state (id, state, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
        )
        .bind('workspace', JSON.stringify(state), new Date().toISOString())
        .run(),
      10_000,
      'Cloudflare D1 write timed out (10s).',
    );
    return state;
  }

  // MongoDB Atlas is the central source of truth (non-Worker environments).
  if (isMongoConfigured()) {
    await saveMongoState(state);
    return state;
  }

  // Neon Postgres is the central source of truth (non-Worker environments).
  if (isNeonConfigured()) {
    await saveNeonState(state);
    return state;
  }

  ensureDbDir();
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
  return state;
}

export async function resetDb(): Promise<EcosystemState> {
  const initial = createDefaultState();
  return saveDb(initial);
}

export function nowStamp(): string {
  return new Date().toISOString().slice(0, 16).replace('T', ' ');
}
