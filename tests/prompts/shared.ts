// tests/prompts/shared.ts — shared test infrastructure for AI prompt routes.
// WRITE-TESTS-ONLY artifact: no source files are modified.
import express from 'express';
import { initPromptTables, PromptStore, PromptService, registerPromptRoutes } from '../../server/prompts.ts';

export type Row = Record<string, any>;

export const ADMIN_TOKEN = 'test-admin-token';
export const auth = { Authorization: `Bearer ${ADMIN_TOKEN}` };

// ---------------------------------------------------------------------------
// Fake D1: prepare/bind/first/all/run backed by Maps, with a handler per exact
// SQL statement used by server/prompts/store.ts.
// ---------------------------------------------------------------------------
export class FakeD1 {
  prompts = new Map<string, Row>();
  versions = new Map<string, Row>(); // key: "${promptKey}:${version}"
  evals = new Map<string, Row>();
  rollouts = new Map<string, Row>(); // key: target

  async exec() {
    return { success: true };
  }

  prepare(sql: string): any {
    const db = this;
    let params: unknown[] = [];
    const stmt: any = {
      bind(...values: unknown[]) {
        params = values;
        return stmt;
      },
      async first() {
        return db.execute(sql, params)[0] ?? null;
      },
      async all() {
        return { results: db.execute(sql, params), success: true };
      },
      async run() {
        db.execute(sql, params);
        return { success: true };
      },
    };
    return stmt;
  }

  execute(rawSql: string, p: unknown[]): Row[] {
    const sql = rawSql.replace(/\s+/g, ' ').trim().toLowerCase();
    for (const [pattern, handler] of HANDLERS) {
      if (pattern.test(sql)) return handler(this, p as any[]);
    }
    throw new Error(`FakeD1: unhandled SQL: ${rawSql}`);
  }
}

export const allRows = (m: Map<string, Row>) => [...m.values()];

type Handler = (db: FakeD1, p: any[]) => Row[];
export const HANDLERS: Array<[RegExp, Handler]> = [
  [/^create (table|index)/, () => []],

  // ---- prompts ----
  [
    /^insert into ai_prompts \(key, name, description, created_at, updated_at\)/,
    (db, p) => {
      db.prompts.set(String(p[0]), {
        key: p[0],
        name: p[1],
        description: p[2],
        created_at: p[3],
        updated_at: p[4],
      });
      return [];
    },
  ],
  [
    /^select key, name, description, created_at, updated_at from ai_prompts where key = \?$/,
    (db, p) => {
      const row = db.prompts.get(String(p[0]));
      return row ? [row] : [];
    },
  ],
  [
    /^select key, name, description, created_at, updated_at from ai_prompts order by key$/,
    (db) => allRows(db.prompts).sort((a, b) => String(a.key).localeCompare(String(b.key))),
  ],

  // ---- versions ----
  [
    /^insert into ai_prompt_versions \(/,
    (db, p) => {
      // p: id, prompt_key, version, status, system_prompt, user_template, variables, model, params, created_by, created_at, updated_at, rollout_pct
      const promptKey = String(p[1]);
      const version = Number(p[2]);
      const row: Row = {
        id: p[0],
        prompt_key: promptKey,
        version,
        status: p[3],
        system_prompt: p[4],
        user_template: p[5],
        variables: p[6] ? JSON.parse(String(p[6])) : [],
        model: p[7],
        params: p[8] ? JSON.parse(String(p[8])) : {},
        created_by: p[9],
        created_at: p[10],
        updated_at: p[11],
        rollout_pct: p[12] ?? 0,
        eval_id: null,
        rollout_target: null,
        archived_at: null,
      };
      db.versions.set(`${promptKey}:${version}`, row);
      return [];
    },
  ],
  [
    /^select id, prompt_key, version, status, system_prompt, user_template, variables, model, params, created_by, created_at, updated_at, eval_id, rollout_target, rollout_pct, archived_at from ai_prompt_versions where prompt_key = \? and version = \?$/,
    (db, p) => {
      const row = db.versions.get(`${String(p[0])}:${Number(p[1])}`);
      return row ? [row] : [];
    },
  ],
  [
    /^select id, prompt_key, version, status, system_prompt, user_template, variables, model, params, created_by, created_at, updated_at, eval_id, rollout_target, rollout_pct, archived_at from ai_prompt_versions where prompt_key = \? order by version$/,
    (db, p) => {
      const promptKey = String(p[0]);
      return allRows(db.versions)
        .filter((v) => v.prompt_key === promptKey)
        .sort((a, b) => Number(a.version) - Number(b.version));
    },
  ],
  [
    /^update ai_prompt_versions set status = \?, updated_at = \? where prompt_key = \? and version = \?$/,
    (db, p) => {
      // p: status, updated_at, prompt_key, version
      const key = `${String(p[2])}:${Number(p[3])}`;
      const row = db.versions.get(key);
      if (!row) return [];
      row.status = p[0];
      row.updated_at = p[1];
      return [];
    },
  ],
  [
    /^update ai_prompt_versions set status = \?, updated_at = \?, archived_at = \? where prompt_key = \? and version = \?$/,
    (db, p) => {
      // p: status, updated_at, archived_at, prompt_key, version
      const key = `${String(p[3])}:${Number(p[4])}`;
      const row = db.versions.get(key);
      if (!row) return [];
      row.status = p[0];
      row.updated_at = p[1];
      row.archived_at = p[2];
      return [];
    },
  ],

  // ---- evals ----
  [
    /^insert into ai_prompt_evals \(/,
    (db, p) => {
      db.evals.set(String(p[0]), {
        id: p[0],
        prompt_key: p[1],
        version: p[2],
        dataset_id: p[3],
        passed: p[4],
        score: p[5],
        details: p[6] ? JSON.parse(String(p[6])) : {},
        baseline_version: p[7],
        delta_score: p[8],
        created_at: p[9],
      });
      return [];
    },
  ],
  [
    /^select id, prompt_key, version, dataset_id, passed, score, details, baseline_version, delta_score, created_at from ai_prompt_evals where prompt_key = \? order by created_at desc$/,
    (db, p) => {
      return allRows(db.evals)
        .filter((e) => e.prompt_key === String(p[0]))
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
  ],
  [
    /^select id, prompt_key, version, dataset_id, passed, score, details, baseline_version, delta_score, created_at from ai_prompt_evals where id = \?$/,
    (db, p) => {
      const row = db.evals.get(String(p[0]));
      return row ? [row] : [];
    },
  ],

  // ---- rollouts ----
  [
    /^insert into ai_prompt_rollouts \(/,
    (db, p) => {
      db.rollouts.set(String(p[3]), {
        id: p[0],
        prompt_key: p[1],
        version: p[2],
        target: p[3],
        pct: p[4],
        status: p[5],
        rolled_back_to: p[6],
        reason: p[7],
        created_at: p[8],
        updated_at: p[9],
      });
      return [];
    },
  ],
  [
    /^select id, prompt_key, version, target, pct, status, rolled_back_to, reason, created_at, updated_at from ai_prompt_rollouts where target = \?$/,
    (db, p) => {
      const row = db.rollouts.get(String(p[0]));
      return row ? [row] : [];
    },
  ],
  [
    /^update ai_prompt_rollouts set version = \?, pct = \?, status = \?, rolled_back_to = \?, reason = \?, updated_at = \? where target = \?$/,
    (db, p) => {
      // p: version, pct, status, rolled_back_to, reason, updated_at, target
      const target = String(p[6]);
      const row = db.rollouts.get(target);
      if (!row) return [];
      row.version = p[0];
      row.pct = p[1];
      row.status = p[2];
      row.rolled_back_to = p[3];
      row.reason = p[4];
      row.updated_at = p[5];
      return [];
    },
  ],
];

// ---------------------------------------------------------------------------
// App bootstrap: fresh express app per scenario.
// ---------------------------------------------------------------------------
export function makeEnv(db: FakeD1, overrides: Row = {}): any {
  return {
    DB: db,
    ADMIN_TOKEN,
    ...overrides,
  };
}

export async function freshApp(overrides: Row = {}) {
  const db = new FakeD1();
  const env = makeEnv(db, overrides);
  const app = express();
  app.use(express.json());
  const store = new PromptStore(db);
  const service = new PromptService(store);
  await initPromptTables(db);
  registerPromptRoutes(app, service);
  app.use(((err: any, _req: any, res: any, _next: any) => {
    res.status(500).json({ error: err?.message || 'stub error' });
  }) as any);
  return { app, db, env };
}
