// src/types/domain.ts — multi-domain CRM integration types
// Extracted from src/types.ts (Phase 1: module separation)
import type { DomainEventType } from './core.ts';

export interface CrmDomainIntegration {
  id: string;
  source_id: string;
  name: string;
  business_identity?: string;
  active: boolean;
  permitted_event_types: DomainEventType[];
  secret_hash?: string;
  health_status: import('./core.ts').DomainHealthStatus;
  last_successful_event?: string;
  lead_count: number;
  customer_count: number;
  order_count: number;
  attributed_revenue: number;
  created_at: string;
  updated_at: string;
}

export interface CrmIntegrationEvent {
  id: string;
  event_id: string;
  event_type: DomainEventType;
  source_domain: string;
  source_site?: string;
  occurred_at: string;
  customer_id?: string;
  lead_id?: string;
  payload: Record<string, unknown>;
  received_at: string;
  processed: boolean;
}

export interface CrmIntegrationFailure {
  id: string;
  event_id?: string;
  source_domain: string;
  event_type?: DomainEventType;
  error: string;
  received_at: string;
  retried: number;
}

export interface DomainEventIngestRequest {
  event_id: string;
  event_type: DomainEventType;
  source_domain: string;
  source_site?: string;
  occurred_at?: string;
  customer_id?: string;
  lead_id?: string;
  payload?: Record<string, unknown>;
}

export interface DomainHealthSummary {
  source_id: string;
  name: string;
  active: boolean;
  health_status: import('./core.ts').DomainHealthStatus;
  last_successful_event?: string;
  lead_count: number;
  customer_count: number;
  order_count: number;
  attributed_revenue: number;
  event_count_24h?: number;
  failure_count_24h?: number;
}
