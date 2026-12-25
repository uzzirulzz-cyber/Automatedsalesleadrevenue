// src/types/communication.ts — communication provider, conversation, and message types
// Extracted from src/types.ts (Phase 1: module separation)

export interface CommunicationAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  url?: string;
}

export interface CommunicationMessage {
  id: string;
  conversationId: string;
  channel: import('./core.ts').CommunicationChannel;
  direction: 'in' | 'out';
  from: string;
  to: string;
  subject?: string;
  body: string;
  status: 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
  providerMessageId?: string;
  idempotencyKey?: string;
  timestamp: string;
  attachments?: CommunicationAttachment[];
  leadId?: number;
  customerId?: string;
}

export interface CommunicationConversation {
  id: string;
  channel: import('./core.ts').CommunicationChannel;
  participantName: string;
  participantPhone?: string;
  participantEmail?: string;
  subject?: string;
  lastMessageAt: string;
  unreadCount: number;
  status: 'open' | 'pending' | 'closed' | 'assigned';
  assignedTo?: string;
  leadId?: number;
  customerId?: string;
}

export interface CommunicationProvider {
  id: string;
  name: string;
  channel: import('./core.ts').CommunicationChannel;
  provider: string;
  status: import('./core.ts').CommunicationProviderStatus;
  configured: boolean;
  authenticated: boolean;
  approved: boolean;
  operational: boolean;
  senderIdentity?: string;
  webhookUrl?: string;
  lastSuccessfulSync?: string;
  lastError?: string;
  lastErrorAt?: string;
  requires: string[];
}

export interface CommunicationState {
  providers: CommunicationProvider[];
  conversations: CommunicationConversation[];
  messages: CommunicationMessage[];
}
