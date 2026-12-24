// server/communications/index.ts — barrel re-export for backward compatibility
// Phase 1: server/communications.ts was split into focused modules under this directory.
// The public API is unchanged; import from '../communications.ts' still works.

// Outbound sending
export { sendMessage } from './sending.ts';
export type { SendMessageInput, SendMessageResult } from './sending.ts';

// Providers
export { resolveProviders, resolveProviderStatus } from './providers.ts';

// Webhooks
export { processInboundWebhook, verifyInboundWebhookSignature } from './webhook.ts';
export type { InboundWebhookInput, InboundWebhookResult } from './webhook.ts';

// Conversations
export { getConversations, getConversation, sendConversationMessage } from './conversation.ts';
export type { SendConversationMessageInput } from './conversation.ts';

// History
export { getCommunicationHistory } from './history.ts';

// State
export { getCommunicationState, getDefaultCommunicationState } from './state.ts';
