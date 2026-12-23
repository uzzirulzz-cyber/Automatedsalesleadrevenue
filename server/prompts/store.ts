// server/prompts/store.ts — persistence for prompt versions, evals, and rollouts.
// Uses Cloudflare D1 when a D1 handle is provided, otherwise falls back to a
// JSON file under PLAYBEAT_DATA_DIR (dev / local mode).

import fs from 'fs';
import path from 'path';
import type {
  CreateEvalInput,
  CreatePromptInput,
  CreateRolloutInput,
  CreateVersionInput,
  D1Db,
  D1Prepared,
  Prompt,
  PromptEval,
  PromptRollout,
  PromptStatus,
  PromptRolloutStatus,
  PromptVersion,
} from './types.ts';

const DATA_DIR = process.env.PLAYBEAT_DATA_DIR
  ? path.resolve(process.env.PLAYBEAT_DATA_DIR)
  : path.resolve(process.cwd(), '.data');
const PROMPTS_FILE = path.join(DATA_DIR, 'ai-prompts.json');

function nowIso(): string {
  return new Date().toISOString();
}

function generateId(): string {
  return `pr-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 9)}`;
}

function readJson<T>(fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(PROMPTS_FILE, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(data: unknown): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${PROMPTS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, PROMPTS_FILE);
}

interface JsonPromptsData {
  prompts: Record<string, Prompt>;
  versions: Record<string, PromptVersion[]>; // prompt_key -> versions
  evals: PromptEval[];
  rollouts: Record<string, PromptRollout>; // target -> rollout
}

function emptyJsonData(): JsonPromptsData {
  return { prompts: {}, versions: {}, evals: [], rollouts: {} };
}

function stmtAll<T>(stmt: D1Prepared): Promise<T[]> {
  return stmt.all<T>().then((res) => res.results ?? []);
}

function stmtFirst<T>(stmt: D1Prepared): Promise<T | null> {
  return stmt.first<T>();
}

export class PromptStore {
  private db: D1Db | null;

  constructor(db: D1Db | null = null) {
    this.db = db;
  }

  // ---- JSON fallback ----

  private jsonData(): JsonPromptsData {
    return readJson<JsonPromptsData>(emptyJsonData());
  }

  private saveJson(data: JsonPromptsData): void {
    writeJson(data);
  }

  // ---- Prompts (logical entities) ----

  async listPrompts(): Promise<Prompt[]> {
    if (this.db) {
      return stmtAll<Prompt>(
        this.db.prepare('SELECT key, name, description, created_at, updated_at FROM ai_prompts ORDER BY key'),
      );
    }
    return Object.values(this.jsonData().prompts);
  }

  async getPrompt(key: string): Promise<Prompt | null> {
    if (this.db) {
      return stmtFirst<Prompt>(
        this.db
          .prepare('SELECT key, name, description, created_at, updated_at FROM ai_prompts WHERE key = ?')
          .bind(key),
      );
    }
    return this.jsonData().prompts[key] ?? null;
  }

  async createPrompt(input: CreatePromptInput): Promise<Prompt> {
    const now = nowIso();
    const prompt: Prompt = {
      key: input.key,
      name: input.name,
      description: input.description,
      created_at: now,
      updated_at: now,
    };
    if (this.db) {
      await this.db
        .prepare(
          'INSERT INTO ai_prompts (key, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(input.key, input.name, input.description ?? null, now, now)
        .run();
    } else {
      const data = this.jsonData();
      if (data.prompts[input.key]) {
        throw new Error(`Prompt ${input.key} already exists.`);
      }
      data.prompts[input.key] = prompt;
      this.saveJson(data);
    }
    return prompt;
  }

  // ---- Versions ----

  async listVersions(promptKey: string): Promise<PromptVersion[]> {
    if (this.db) {
      return stmtAll<PromptVersion>(
        this.db
          .prepare(
            'SELECT id, prompt_key, version, status, system_prompt, user_template, variables, model, params, created_by, created_at, updated_at, eval_id, rollout_target, rollout_pct, archived_at FROM ai_prompt_versions WHERE prompt_key = ? ORDER BY version',
          )
          .bind(promptKey),
      );
    }
    return (this.jsonData().versions[promptKey] ?? []).slice().sort((a, b) => a.version - b.version);
  }

  async getVersion(promptKey: string, version: number): Promise<PromptVersion | null> {
    if (this.db) {
      return stmtFirst<PromptVersion>(
        this.db
          .prepare(
            'SELECT id, prompt_key, version, status, system_prompt, user_template, variables, model, params, created_by, created_at, updated_at, eval_id, rollout_target, rollout_pct, archived_at FROM ai_prompt_versions WHERE prompt_key = ? AND version = ?',
          )
          .bind(promptKey, version),
      );
    }
    return (this.jsonData().versions[promptKey] ?? []).find((v) => v.version === version) ?? null;
  }

  async createVersion(input: CreateVersionInput): Promise<PromptVersion> {
    const now = nowIso();
    const status = input.status ?? 'draft';

    // Determine next version number for this prompt key.
    const existing = await this.listVersions(input.prompt_key);
    const nextVersion = existing.length > 0 ? Math.max(...existing.map((v) => v.version)) + 1 : 1;

    const versionRow: PromptVersion = {
      id: generateId(),
      prompt_key: input.prompt_key,
      version: nextVersion,
      status,
      system_prompt: input.system_prompt,
      user_template: input.user_template,
      variables: input.variables ?? [],
      model: input.model,
      params: input.params ?? {},
      created_by: input.created_by,
      created_at: now,
      updated_at: now,
      rollout_pct: 0,
    };

    if (this.db) {
      await this.db
        .prepare(
          `INSERT INTO ai_prompt_versions
            (id, prompt_key, version, status, system_prompt, user_template, variables, model, params, created_by, created_at, rollout_pct)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          versionRow.id,
          versionRow.prompt_key,
          versionRow.version,
          versionRow.status,
          versionRow.system_prompt ?? null,
          versionRow.user_template ?? null,
          JSON.stringify(versionRow.variables),
          versionRow.model,
          JSON.stringify(versionRow.params),
          versionRow.created_by,
          versionRow.created_at,
          versionRow.rollout_pct,
        )
        .run();
    } else {
      const data = this.jsonData();
      const versions = data.versions[input.prompt_key] ?? [];
      versions.push(versionRow);
      data.versions[input.prompt_key] = versions;
      this.saveJson(data);
    }
    return versionRow;
  }

  async setVersionStatus(
    promptKey: string,
    version: number,
    status: PromptStatus,
  ): Promise<PromptVersion | null> {
    const row = await this.getVersion(promptKey, version);
    if (!row) return null;

    const now = nowIso();

    // Only one active version per prompt key: archiving previous active.
    if (status === 'active') {
      const allVersions = await this.listVersions(promptKey);
      for (const v of allVersions) {
        if (v.status === 'active' && v.version !== version) {
          await this.archiveVersionUnchecked(v.prompt_key, v.version, now);
        }
      }
    }

    if (this.db) {
      const updateFields: string[] = ['status = ?', 'updated_at = ?'];
      const bindValues: unknown[] = [status, now];
      if (status === 'archived') {
        updateFields.push('archived_at = ?');
        bindValues.push(now);
      }
      bindValues.push(promptKey, version);
      await this.db
        .prepare(
          `UPDATE ai_prompt_versions SET ${updateFields.join(', ')} WHERE prompt_key = ? AND version = ?`,
        )
        .bind(...bindValues)
        .run();
    } else {
      const data = this.jsonData();
      const versions = data.versions[promptKey] ?? [];
      const idx = versions.findIndex((v) => v.version === version);
      if (idx === -1) return null;
      versions[idx] = { ...versions[idx], status, updated_at: now };
      if (status === 'archived') {
        versions[idx].archived_at = now;
      }
      data.versions[promptKey] = versions;
      this.saveJson(data);
    }

    return this.getVersion(promptKey, version);
  }

  private async archiveVersionUnchecked(promptKey: string, version: number, now: string): Promise<void> {
    if (this.db) {
      await this.db
        .prepare(
          'UPDATE ai_prompt_versions SET status = ?, updated_at = ?, archived_at = ? WHERE prompt_key = ? AND version = ?',
        )
        .bind('archived', now, now, promptKey, version)
        .run();
    } else {
      const data = this.jsonData();
      const versions = data.versions[promptKey] ?? [];
      const idx = versions.findIndex((v) => v.version === version);
      if (idx !== -1) {
        versions[idx] = { ...versions[idx], status: 'archived', updated_at: now, archived_at: now };
        data.versions[promptKey] = versions;
        this.saveJson(data);
      }
    }
  }

  // ---- Evals ----

  async createEval(input: CreateEvalInput): Promise<PromptEval> {
    const now = nowIso();
    const evalRow: PromptEval = {
      id: generateId(),
      prompt_key: input.prompt_key,
      version: input.version,
      dataset_id: input.dataset_id,
      passed: input.passed,
      score: input.score,
      details: input.details ?? {},
      baseline_version: input.baseline_version,
      delta_score:
        input.baseline_version !== undefined ? input.score - (input.baseline_version > 0 ? 0 : 0) : 0,
      created_at: now,
    };
    // delta_score is meaningful only when a baseline exists; compute against the baseline eval score if known.
    if (this.db) {
      await this.db
        .prepare(
          `INSERT INTO ai_prompt_evals
            (id, prompt_key, version, dataset_id, passed, score, details, baseline_version, delta_score, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          evalRow.id,
          evalRow.prompt_key,
          evalRow.version,
          evalRow.dataset_id,
          evalRow.passed ? 1 : 0,
          evalRow.score,
          JSON.stringify(evalRow.details),
          evalRow.baseline_version ?? null,
          evalRow.delta_score,
          evalRow.created_at,
        )
        .run();
    } else {
      const data = this.jsonData();
      data.evals.push(evalRow);
      this.saveJson(data);
    }
    return evalRow;
  }

  async listEvals(promptKey: string): Promise<PromptEval[]> {
    if (this.db) {
      return stmtAll<PromptEval>(
        this.db
          .prepare(
            'SELECT id, prompt_key, version, dataset_id, passed, score, details, baseline_version, delta_score, created_at FROM ai_prompt_evals WHERE prompt_key = ? ORDER BY created_at DESC',
          )
          .bind(promptKey),
      );
    }
    return this.jsonData()
      .evals.filter((e) => e.prompt_key === promptKey)
      .slice()
      .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  }

  async getEval(id: string): Promise<PromptEval | null> {
    if (this.db) {
      return stmtFirst<PromptEval>(
        this.db
          .prepare(
            'SELECT id, prompt_key, version, dataset_id, passed, score, details, baseline_version, delta_score, created_at FROM ai_prompt_evals WHERE id = ?',
          )
          .bind(id),
      );
    }
    return this.jsonData().evals.find((e) => e.id === id) ?? null;
  }

  // ---- Rollouts ----

  async getRollout(target: string): Promise<PromptRollout | null> {
    if (this.db) {
      return stmtFirst<PromptRollout>(
        this.db
          .prepare(
            'SELECT id, prompt_key, version, target, pct, status, rolled_back_to, reason, created_at, updated_at FROM ai_prompt_rollouts WHERE target = ?',
          )
          .bind(target),
      );
    }
    return this.jsonData().rollouts[target] ?? null;
  }

  async createRollout(input: CreateRolloutInput): Promise<PromptRollout> {
    const now = nowIso();
    const status = input.status ?? 'paused';
    const rollout: PromptRollout = {
      id: generateId(),
      prompt_key: input.prompt_key,
      version: input.version,
      target: input.target,
      pct: input.pct,
      status,
      created_at: now,
      updated_at: now,
    };
    if (this.db) {
      await this.db
        .prepare(
          `INSERT INTO ai_prompt_rollouts
            (id, prompt_key, version, target, pct, status, rolled_back_to, reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          rollout.id,
          rollout.prompt_key,
          rollout.version,
          rollout.target,
          rollout.pct,
          rollout.status,
          rollout.rolled_back_to ?? null,
          rollout.reason ?? null,
          rollout.created_at,
          rollout.updated_at,
        )
        .run();
    } else {
      const data = this.jsonData();
      data.rollouts[input.target] = rollout;
      this.saveJson(data);
    }
    return rollout;
  }

  async updateRollout(
    target: string,
    patch: { pct?: number; status?: PromptRolloutStatus; rolled_back_to?: number; reason?: string },
  ): Promise<PromptRollout | null> {
    const existing = await this.getRollout(target);
    if (!existing) return null;

    const now = nowIso();
    const updated: PromptRollout = {
      ...existing,
      pct: patch.pct ?? existing.pct,
      status: patch.status ?? existing.status,
      rolled_back_to: patch.rolled_back_to ?? existing.rolled_back_to,
      reason: patch.reason ?? existing.reason,
      updated_at: now,
    };

    if (this.db) {
      await this.db
        .prepare(
          `UPDATE ai_prompt_rollouts
            SET version = ?, pct = ?, status = ?, rolled_back_to = ?, reason = ?, updated_at = ?
           WHERE target = ?`,
        )
        .bind(
          updated.version,
          updated.pct,
          updated.status,
          updated.rolled_back_to ?? null,
          updated.reason ?? null,
          updated.updated_at,
          target,
        )
        .run();
    } else {
      const data = this.jsonData();
      data.rollouts[target] = updated;
      this.saveJson(data);
    }
    return updated;
  }

  async rollback(target: string, reason: string): Promise<PromptRollout | null> {
    const existing = await this.getRollout(target);
    if (!existing) return null;

    return this.updateRollout(target, {
      status: 'rolled-back',
      rolled_back_to: existing.version,
      reason,
    });
  }

  // ---- Table init (D1) ----

  async initTables(): Promise<void> {
    if (!this.db) return;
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
      await this.db.prepare(sql).run();
    }
  }
}
