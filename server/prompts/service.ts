// server/prompts/service.ts — business logic for prompt versioning, evaluation, rollout, rollback.

import type {
  CreateEvalInput,
  CreatePromptInput,
  CreateRolloutInput,
  CreateVersionInput,
  Prompt,
  PromptEval,
  PromptRollout,
  PromptStatus,
  PromptRolloutStatus,
  PromptVersion,
} from './types.ts';
import { PromptStore } from './store.ts';

export class PromptService {
  private store: PromptStore;

  constructor(store: PromptStore) {
    this.store = store;
  }

  // ---- Prompts ----

  async listPrompts(): Promise<Prompt[]> {
    return this.store.listPrompts();
  }

  async getPrompt(key: string): Promise<Prompt | null> {
    return this.store.getPrompt(key);
  }

  async createPrompt(input: CreatePromptInput): Promise<{ prompt: Prompt; version: PromptVersion }> {
    const existing = await this.store.getPrompt(input.key);
    if (existing) {
      throw new Error(`Prompt ${input.key} already exists.`);
    }
    const prompt = await this.store.createPrompt(input);
    // Version 1 is always created as a draft.
    const version = await this.store.createVersion({
      prompt_key: input.key,
      model: input.key, // default model derived from key; callers override
      created_by: 'system',
      status: 'draft',
    });
    return { prompt, version };
  }

  // ---- Versions ----

  async listVersions(promptKey: string): Promise<PromptVersion[]> {
    return this.store.listVersions(promptKey);
  }

  async getVersion(promptKey: string, version: number): Promise<PromptVersion | null> {
    return this.store.getVersion(promptKey, version);
  }

  async createVersion(input: CreateVersionInput): Promise<PromptVersion> {
    return this.store.createVersion(input);
  }

  async setVersionStatus(
    promptKey: string,
    version: number,
    status: PromptStatus,
  ): Promise<PromptVersion | null> {
    return this.store.setVersionStatus(promptKey, version, status);
  }

  // ---- Evals ----

  async createEval(input: CreateEvalInput): Promise<PromptEval> {
    // Verify the version exists before recording an eval.
    const version = await this.store.getVersion(input.prompt_key, input.version);
    if (!version) {
      throw new Error(`Version ${input.version} of prompt ${input.prompt_key} not found.`);
    }
    return this.store.createEval(input);
  }

  async listEvals(promptKey: string): Promise<PromptEval[]> {
    return this.store.listEvals(promptKey);
  }

  async getEval(id: string): Promise<PromptEval | null> {
    return this.store.getEval(id);
  }

  // ---- Rollouts ----

  async getRollout(target: string): Promise<PromptRollout | null> {
    return this.store.getRollout(target);
  }

  async createRollout(input: CreateRolloutInput): Promise<PromptRollout> {
    const existing = await this.store.getRollout(input.target);
    if (existing) {
      throw new Error(`Rollout for target ${input.target} already exists.`);
    }
    return this.store.createRollout(input);
  }

  async updateRollout(
    target: string,
    patch: { pct?: number; status?: PromptRolloutStatus; rolled_back_to?: number; reason?: string },
  ): Promise<PromptRollout | null> {
    return this.store.updateRollout(target, patch);
  }

  async rollback(target: string, reason: string): Promise<PromptRollout | null> {
    return this.store.rollback(target, reason);
  }

  // ---- Active version resolution ----

  async resolveActive(promptKey: string, target?: string): Promise<PromptVersion | null> {
    // 1. If an active rollout exists for the target, serve that version.
    if (target) {
      const rollout = await this.store.getRollout(target);
      if (rollout && rollout.status === 'active' && rollout.pct > 0) {
        return this.store.getVersion(rollout.prompt_key, rollout.version);
      }
    }
    // 2. Otherwise serve the active version of the prompt key.
    const versions = await this.store.listVersions(promptKey);
    const active = versions.find((v) => v.status === 'active');
    if (active) return active;
    // Fall back to version 1 when no active version exists (e.g. after rollback).
    return versions.find((v) => v.version === 1) ?? null;
  }
}
