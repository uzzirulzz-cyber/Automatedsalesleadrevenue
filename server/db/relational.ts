// server/db/relational.ts — one relational access path for both runtimes.
//
// Cloudflare Workers supply a D1 binding (env.DB); Node, Docker and the test suite
// fall back to node:sqlite on a file inside the workspace data directory. Both are
// exposed through the same D1-shaped interface (prepare/bind/all/first/run + exec),
// so the tenant, RBAC and payment-ledger SQL is identical in every environment and
// the migrations in migrations/ are the ones actually executed locally.

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './connection.ts';

/**
 * node:sqlite is resolved lazily through process.getBuiltinModule: it is a value import,
 * and Cloudflare Workers do not implement it. The Worker always supplies a D1 binding, so
 * this path is only reached on Node — but a static import would still land in the bundle.
 */
type SqliteModule = { DatabaseSync: new (file: string) => DatabaseSync };
let sqliteModule: SqliteModule | null = null;

function loadSqliteModule(): SqliteModule {
  if (sqliteModule) return sqliteModule;
  const getBuiltin = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  if (typeof getBuiltin !== 'function') {
    throw new Error('node:sqlite is unavailable in this runtime; pass a D1 binding (env.DB).');
  }
  const loaded = getBuiltin('node:sqlite') as Partial<SqliteModule> | undefined;
  if (!loaded?.DatabaseSync) {
    throw new Error('node:sqlite is not supported in this runtime; pass a D1 binding (env.DB).');
  }
  sqliteModule = { DatabaseSync: loaded.DatabaseSync };
  return sqliteModule;
}

export type Row = Record<string, unknown>;

export interface RelationalStatement {
  bind(...values: unknown[]): RelationalStatement;
  all<T = Row>(): Promise<{ results: T[] }>;
  first<T = Row>(): Promise<T | null>;
  run(): Promise<{ success: boolean; meta: { changes: number; last_row_id: number } }>;
}

export interface RelationalDb {
  prepare(sql: string): RelationalStatement;
  exec(sql: string): Promise<{ count: number }>;
  dialect: 'sqlite' | 'd1';
  location: string;
}

const MIGRATIONS_TABLE = 'schema_migrations';

function coerce(value: unknown): string | number | bigint | null | Buffer {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value as Uint8Array);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

class SqliteStatement implements RelationalStatement {
  private readonly values: unknown[];

  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    values: unknown[] = [],
  ) {
    this.values = values;
  }

  bind(...values: unknown[]): RelationalStatement {
    return new SqliteStatement(this.db, this.sql, values);
  }

  async all<T = Row>(): Promise<{ results: T[] }> {
    const rows = this.db.prepare(this.sql).all(...(this.values.map(coerce) as never[])) as T[];
    return { results: rows };
  }

  async first<T = Row>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...(this.values.map(coerce) as never[])) as T | undefined;
    return row ?? null;
  }

  async run(): Promise<{ success: true; meta: { changes: number; last_row_id: number } }> {
    const result = this.db.prepare(this.sql).run(...(this.values.map(coerce) as never[]));
    return {
      success: true,
      meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) },
    };
  }
}

class SqliteDb implements RelationalDb {
  readonly dialect = 'sqlite' as const;

  constructor(
    readonly db: DatabaseSync,
    readonly location: string,
  ) {}

  prepare(sql: string): RelationalStatement {
    return new SqliteStatement(this.db, sql);
  }

  async exec(sql: string): Promise<{ count: number }> {
    this.db.exec(sql);
    return { count: 1 };
  }
}

/** Minimal wrapper so a D1 binding satisfies the same interface. */
class D1Db implements RelationalDb {
  readonly dialect = 'd1' as const;
  readonly location = 'd1-binding';

  constructor(private readonly binding: any) {}

  prepare(sql: string): RelationalStatement {
    return this.binding.prepare(sql) as RelationalStatement;
  }

  async exec(sql: string): Promise<{ count: number }> {
    const result = await this.binding.exec(sql);
    return { count: Array.isArray(result?.results) ? result.results.length : 0 };
  }
}

const openDatabases = new Map<string, SqliteDb>();

export function sqliteDatabasePath(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.PLAYBEAT_SQLITE_PATH) return process.env.PLAYBEAT_SQLITE_PATH;
  return path.join(DATA_DIR, 'playbeat-crm.sqlite');
}

export function openSqliteDatabase(filePath = sqliteDatabasePath()): SqliteDb {
  const cached = openDatabases.get(filePath);
  if (cached) return cached;
  if (filePath !== ':memory:') fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const { DatabaseSync } = loadSqliteModule();
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  const wrapped = new SqliteDb(db, filePath);
  openDatabases.set(filePath, wrapped);
  return wrapped;
}

/** D1 when a binding is present (Worker), otherwise the local SQLite database. */
export function getRelationalDb(env: { DB?: any } | null | undefined, sqlitePath?: string): RelationalDb {
  if (env?.DB?.prepare) return new D1Db(env.DB);
  return openSqliteDatabase(sqlitePath);
}

export function closeRelationalDatabases(): void {
  for (const db of openDatabases.values()) {
    try {
      db.db.close();
    } catch {
      // Already closed.
    }
  }
  openDatabases.clear();
}

function migrationFiles(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

/**
 * Applies migrations/*.sql in filename order inside a transaction per file, recording
 * each name so re-running is a no-op. Never drops or rewrites existing tables, and
 * rolls back a failed file so a half-applied migration cannot persist.
 */
export async function applyMigrations(
  db: RelationalDb,
  migrationsDir = path.resolve(process.cwd(), 'migrations'),
): Promise<{ applied: string[]; skipped: string[]; dialect: 'sqlite' | 'd1' }> {
  await db.exec(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`,
  );

  if (db.dialect === 'd1') {
    // D1 migrations are applied by `wrangler d1 migrations apply`; the Worker runtime
    // has no filesystem access to migrations/, so it only records what it can see.
    return { applied: [], skipped: [], dialect: 'd1' };
  }

  if (!fs.existsSync(migrationsDir)) return { applied: [], skipped: [], dialect: db.dialect };

  const recorded = new Set(
    (await db.prepare(`SELECT name FROM ${MIGRATIONS_TABLE}`).all()).results.map((row) => String(row.name)),
  );
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of migrationFiles(migrationsDir)) {
    if (recorded.has(file)) {
      skipped.push(file);
      continue;
    }
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const raw = (db as SqliteDb).db;
    raw.exec('BEGIN');
    try {
      raw.exec(sql);
      raw
        .prepare(`INSERT INTO ${MIGRATIONS_TABLE} (name, applied_at) VALUES (?, ?)`)
        .run(file, new Date().toISOString());
      raw.exec('COMMIT');
      applied.push(file);
    } catch (error) {
      raw.exec('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`, { cause: error });
    }
  }

  return { applied, skipped, dialect: db.dialect };
}

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString('hex')}'`;
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Portable SQL dump used by the backup/restore check. */
export async function dumpDatabase(db: RelationalDb): Promise<string> {
  if (db.dialect !== 'sqlite') throw new Error('dumpDatabase supports the local SQLite database only.');
  const objects = (
    await db
      .prepare(
        `SELECT type, name, sql FROM sqlite_master
         WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
         ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`,
      )
      .all<{ type: string; name: string; sql: string }>()
  ).results;

  const lines = ['PRAGMA foreign_keys=OFF;', 'BEGIN;'];
  for (const object of objects) lines.push(`${object.sql};`);
  const tables = objects.filter((object) => object.type === 'table').map((object) => object.name);
  for (const table of tables) {
    const rows = (await db.prepare(`SELECT * FROM "${table}"`).all()).results;
    for (const row of rows) {
      const columns = Object.keys(row);
      lines.push(
        `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns
          .map((column) => literal(row[column]))
          .join(', ')});`,
      );
    }
  }
  lines.push('COMMIT;', 'PRAGMA foreign_keys=ON;');
  return `${lines.join('\n')}\n`;
}

export async function restoreDatabase(target: RelationalDb, dump: string): Promise<void> {
  await target.exec(dump);
}

export async function integrityCheck(db: RelationalDb): Promise<string> {
  const row = await db.prepare('PRAGMA integrity_check').first<{ integrity_check: string }>();
  return String(row?.integrity_check ?? 'unknown');
}

export async function tableRowCount(db: RelationalDb, table: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).first<{ n: number }>();
  return Number(row?.n ?? 0);
}
