// server/prompts.ts — barrel re-export from focused modules under server/prompts/.
// Public API: initPromptTables, PromptStore, PromptService, registerPromptRoutes.

export { initPromptTables } from './prompts/migration.ts';
export { PromptStore } from './prompts/store.ts';
export { PromptService } from './prompts/service.ts';
export { registerPromptRoutes } from './prompts/routes.ts';
