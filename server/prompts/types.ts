// server/prompts/types.ts — prompt versioning, evaluation, rollout, and rollback types

export type PromptStatus = 'draft' | 'proposed' | 'active' | 'archived';
export type PromptRolloutStatus = 'paused' | 'active' | 'completed' | 'rolled-back';
export type PromptTarget = string;

export interface Prompt {
  key: string;
  name: string;
  description?: string;
  created_at: string;
  updated_at: string;
}

export interface PromptVersion {
  id: string;
  prompt_key: string;
  version: number;
  status: PromptStatus;
  system_prompt?: string;
  user_template?: string;
  variables: string[];
  model: string;
  params: Record<string, unknown>;
  created_by: string;
  created_at: string;
  updated_at: string;
  eval_id?: string;
  rollout_target?: PromptTarget;
  rollout_pct: number;
  archived_at?: string;
}

export interface PromptEval {
  id: string;
  prompt_key: string;
  version: number;
  dataset_id: string;
  passed: boolean;
  score: number;
  details: Record<string, unknown>;
  baseline_version?: number;
  delta_score: number;
  created_at: string;
}

export interface PromptRollout {
  id: string;
  prompt_key: string;
  version: number;
  target: PromptTarget;
  pct: number;
  status: PromptRolloutStatus;
  rolled_back_to?: number;
  reason?: string;
  created_at: string;
  updated_at: string;
}

// ---- Creation inputs ----

export interface CreatePromptInput {
  key: string;
  name: string;
  description?: string;
}

export interface CreateVersionInput {
  prompt_key: string;
  system_prompt?: string;
  user_template?: string;
  variables?: string[];
  model: string;
  params?: Record<string, unknown>;
  created_by: string;
  status?: PromptStatus;
}

export interface CreateEvalInput {
  prompt_key: string;
  version: number;
  dataset_id: string;
  passed: boolean;
  score: number;
  details?: Record<string, unknown>;
  baseline_version?: number;
}

export interface CreateRolloutInput {
  prompt_key: string;
  version: number;
  target: PromptTarget;
  pct: number;
  status?: PromptRolloutStatus;
}

// ---- D1-like database handle used by the store ----

export interface D1Prepared {
  bind(...values: unknown[]): D1Prepared;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

export interface D1Db {
  prepare(query: string): D1Prepared;
  exec?(query: string): Promise<{ success: boolean }>;
}
