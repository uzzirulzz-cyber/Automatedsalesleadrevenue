// server/communications/state.ts — communication state accessors
// Extracted from server/communications.ts (Phase 1: module separation)

import type { CommunicationState } from '../../src/types.ts';
import { loadDb } from '../db/connection.ts';
import { createDefaultCommunicationState } from '../db/state.ts';
import { resolveProviders } from './providers.ts';

export async function getCommunicationState(
  env: Record<string, string | undefined>,
): Promise<CommunicationState> {
  const state = await loadDb();
  const providers = await resolveProviders(env);
  return { ...state.communications, providers };
}

export function getDefaultCommunicationState(): CommunicationState {
  return createDefaultCommunicationState();
}
