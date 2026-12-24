/**
 * Agent Factory - Creates and exports all five autonomous AI sales agents.
 */

import { IntelligenceAgent } from './agent01-intelligence.ts';
import { DevelopmentAgent } from './agent02-development.ts';
import { QuotationAgent } from './agent03-quotation.ts';
import { NegotiationAgent } from './agent04-negotiation.ts';
import { FulfillmentAgent } from './agent05-fulfillment.ts';
import type { AgentId } from './types.ts';
import { BaseAgent } from './base.ts';
import { isMockMode } from '../mockMode.ts';
import {
  registerAgentInstance,
  startOrchestration as startOrchestrationInternal,
  stopOrchestration,
  getOrchestrationStatus,
} from './orchestration.ts';

/**
 * B6: agent flows still contain simulated discovery/payment/acceptance paths.
 * They cannot be started unless the operator explicitly opts in with
 * MOCK_MODE=true (never set this in production).
 */
export async function startOrchestration(): Promise<void> {
  if (!isMockMode()) {
    throw new Error(
      'Autonomous agents are disabled: simulated integrations. Set MOCK_MODE=true to run them (never in production).',
    );
  }
  return startOrchestrationInternal();
}

const agentClasses: Record<AgentId, new () => BaseAgent> = {
  'agent-01-intelligence': IntelligenceAgent,
  'agent-02-development': DevelopmentAgent,
  'agent-03-quotation': QuotationAgent,
  'agent-04-negotiation': NegotiationAgent,
  'agent-05-fulfillment': FulfillmentAgent,
};

const agentInstances = new Map<AgentId, BaseAgent>();

export function createAllAgents(): BaseAgent[] {
  const agents: BaseAgent[] = [];
  for (const [agentId, AgentClass] of Object.entries(agentClasses)) {
    const agent = new AgentClass();
    agentInstances.set(agentId as AgentId, agent);
    registerAgentInstance(agent);
    agents.push(agent);
  }
  return agents;
}

export function getAgentInstance(agentId: AgentId): BaseAgent | undefined {
  return agentInstances.get(agentId);
}

export { stopOrchestration, getOrchestrationStatus };

export const AGENT_IDS: AgentId[] = [
  'agent-01-intelligence',
  'agent-02-development',
  'agent-03-quotation',
  'agent-04-negotiation',
  'agent-05-fulfillment',
];
