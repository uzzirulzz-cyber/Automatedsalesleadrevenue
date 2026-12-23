// server/prompts/index.ts — barrel re-export for the AI prompt module.

export { initPromptTables } from './migration.ts';
export { PromptStore } from './store.ts';
export { PromptService } from './service.ts';
export { registerPromptRoutes } from './routes.ts';

export type {
  Prompt,
  PromptVersion,
  PromptEval,
  PromptRollout,
  PromptStatus,
  CreatePromptInput,
  CreateVersionInput,
  CreateEvalInput,
  CreateRolloutInput,
} from './types.ts';
