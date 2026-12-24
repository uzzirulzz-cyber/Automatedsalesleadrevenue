// src/types/index.ts — barrel re-export for backward compatibility
// Phase 1: src/types.ts was split into focused modules under this directory.
// The public API is unchanged; imports from './types.ts' or '../types' still work.

export * from './core.ts';
export * from './communication.ts';
export * from './workspace.ts';
export * from './crm.ts';
export * from './ai.ts';
export * from './cloudflare.ts';
export * from './google.ts';
export * from './polar.ts';
export * from './storefront.ts';
export * from './qatom.ts';
export * from './meta.ts';
export * from './domain.ts';
export * from './adsense.ts';
export * from './salesflow.ts';
