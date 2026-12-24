// server/prompts/storeIO.ts — module-level IO helpers for the prompt store:
// JSON-file fallback persistence plus D1 statement shims.

import fs from 'fs';
import path from 'path';
import type { D1Prepared, Prompt, PromptEval, PromptRollout, PromptVersion } from './types.ts';

export const DATA_DIR = process.env.PLAYBEAT_DATA_DIR
  ? path.resolve(process.env.PLAYBEAT_DATA_DIR)
  : path.resolve(process.cwd(), '.data');
export const PROMPTS_FILE = path.join(DATA_DIR, 'ai-prompts.json');

export function nowIso(): string {
  return new Date().toISOString();
}

export function generateId(): string {
  return `pr-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function readJson<T>(fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(PROMPTS_FILE, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(data: unknown): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${PROMPTS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, PROMPTS_FILE);
}

export interface JsonPromptsData {
  prompts: Record<string, Prompt>;
  versions: Record<string, PromptVersion[]>; // prompt_key -> versions
  evals: PromptEval[];
  rollouts: Record<string, PromptRollout>; // target -> rollout
}

export function emptyJsonData(): JsonPromptsData {
  return { prompts: {}, versions: {}, evals: [], rollouts: {} };
}

export function stmtAll<T>(stmt: D1Prepared): Promise<T[]> {
  return stmt.all<T>().then((res) => res.results ?? []);
}

export function stmtFirst<T>(stmt: D1Prepared): Promise<T | null> {
  return stmt.first<T>();
}
