// tests/agents/infra/registry.test.ts — split from tests/agentsInfra.test.ts
// (zero behavior change; test bodies moved verbatim). Covers:
//   * agents/types.ts — runtime exports (config tables, transition guard,
//     capabilities).
//   * agents/registry.ts — sessions, heartbeats, performance, health.
//   * agents/registry.ts (full lifecycle bookkeeping) — end-to-end session
//     bookkeeping exercised on the final module graph.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A1, A2, A3, A4, A5, PROBE, aiTest, dbTest, load, mongoTest } from './infraHelpers.ts';

vi.mock('../../../server/ai.ts', () => ({ callNvidia: aiTest.callNvidia }));
vi.mock('../../../server/db.ts', () => ({
  loadDb: dbTest.loadDb,
  saveDb: dbTest.saveDb,
  mutateCreateLead: dbTest.mutateCreateLead,
}));
vi.mock('mongodb', () => ({ MongoClient: mongoTest.FakeMongoClient }));

beforeEach(() => {
  vi.stubEnv('MONGODB_URI', ''); // in-memory fallback by default; hermetic
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  aiTest.reset();
  dbTest.reset();
  mongoTest.reset();
});

// ---------------------------------------------------------------------------
// types.ts — runtime exports (config tables, transition guard, capabilities)
// ---------------------------------------------------------------------------
describe('agents/types.ts', () => {
  it('defines AGENT_CONFIG for all five pipeline agents', async () => {
    const { types } = await load();
    expect(Object.keys(types.AGENT_CONFIG)).toEqual([A1, A2, A3, A4, A5]);
    for (const id of Object.keys(types.AGENT_CONFIG)) {
      expect(types.AGENT_CONFIG[id].dailyTargetUsd).toBe(1000);
      expect(types.AGENT_CONFIG[id].name).toBeTruthy();
      expect(types.AGENT_CONFIG[id].description).toBeTruthy();
    }
    expect(types.AGENT_CONFIG[A1].name).toBe('Global Business Intelligence & Prospecting');
    expect(types.AGENT_CONFIG[A5].name).toBe('Customer Success, Project Fulfillment & Handover');
  });

  it('canTransition validates legal pipeline stage moves', async () => {
    const { types } = await load();
    expect(types.canTransition('DISCOVERED', 'QUALIFIED')).toBe(true);
    expect(types.canTransition('DISCOVERED', 'DISQUALIFIED')).toBe(true);
    expect(types.canTransition('DISCOVERED', 'NEGOTIATION')).toBe(false);
    expect(types.canTransition('ON_HOLD', 'NEGOTIATION')).toBe(true);
    expect(types.canTransition('REFUND_REQUESTED', 'CLOSED_WON')).toBe(true);
    // Terminal stages have no outgoing transitions.
    expect(types.canTransition('CLOSED_WON', 'QUALIFIED')).toBe(false);
    expect(types.PIPELINE_TRANSITIONS['CLOSED_WON']).toEqual([]);
    expect(types.PIPELINE_TRANSITIONS['DISQUALIFIED']).toEqual([]);
    expect(types.PIPELINE_TRANSITIONS['CANCELLED']).toEqual([]);
    // Unknown from-stage falls back to false (optional-chaining branch).
    expect(types.canTransition('NOT_A_STAGE' as any, 'QUALIFIED')).toBe(false);
  });

  it('declares three capabilities per agent with tool/model requirements', async () => {
    const { types } = await load();
    for (const id of [A1, A2, A3, A4, A5]) {
      expect(types.AGENT_CAPABILITIES[id]).toHaveLength(3);
      for (const cap of types.AGENT_CAPABILITIES[id]) {
        expect(cap.name).toBeTruthy();
        expect(cap.description).toBeTruthy();
        expect(Array.isArray(cap.requiredTools)).toBe(true);
        expect(Array.isArray(cap.requiredModels)).toBe(true);
        expect(cap.maxConcurrency).toBeGreaterThan(0);
      }
    }
    expect(types.AGENT_CAPABILITIES[A1][0].name).toBe('global-prospecting');
    expect(types.AGENT_CAPABILITIES[A5][0].name).toBe('project-coordination');
  });

  it('ships the default orchestration config', async () => {
    const { types } = await load();
    expect(types.DEFAULT_ORCHESTRATION_CONFIG).toEqual({
      maxConcurrentTasks: 50,
      taskTimeoutMs: 300000,
      heartbeatIntervalMs: 30000,
      memoryRetentionDays: 90,
      autoRecoveryEnabled: true,
      escalationThreshold: 3,
    });
  });
});

// ---------------------------------------------------------------------------
// registry.ts — sessions, heartbeats, performance, health
// ---------------------------------------------------------------------------
describe('agents/registry.ts', () => {
  it('registerAgent creates a running session retrievable by id', async () => {
    const { registry } = await load();
    expect(registry.getSystemHealth()).toEqual({ healthy: 1, degraded: 0, unhealthy: 0, total: 1 }); // probe heartbeat
    const session = registry.registerAgent(A1);
    expect(session.id).toMatch(/^session-/);
    expect(session.agentId).toBe(A1);
    expect(session.status).toBe('running');
    expect(session.startedAt).toBeTruthy();
    expect(session.tasksProcessed).toBe(0);
    expect(session.revenueGenerated).toBe(0);
    expect(session.leadsProcessed).toBe(0);
    expect(registry.getAgentSession(A1)).toBe(session);
    expect(registry.getAllAgentSessions().filter((s: any) => s.agentId === A1)).toEqual([session]);
    expect(registry.getActiveAgentCount()).toBe(1);
  });

  it('re-registering an agent replaces its session entry', async () => {
    const { registry } = await load();
    const first = registry.registerAgent(A1);
    const second = registry.registerAgent(A1);
    expect(second).not.toBe(first);
    expect(registry.getAgentSession(A1)).toBe(second);
    expect(registry.getAllAgentSessions().filter((s: any) => s.agentId === A1)).toHaveLength(1);
  });

  it('unregisterAgent stamps endedAt/stopped status; unknown agents are a no-op', async () => {
    const { registry } = await load();
    registry.registerAgent(A1);
    registry.registerAgent(A2);
    registry.unregisterAgent(A2);
    expect(registry.getAgentSession(A2)!.status).toBe('stopped');
    expect(registry.getAgentSession(A2)!.endedAt).toBeTruthy();
    expect(registry.getActiveAgentCount()).toBe(1);
    expect(() => registry.unregisterAgent(A4)).not.toThrow();
    expect(registry.getAgentSession(A4)).toBeUndefined();
  });

  it('tracks heartbeats and computes system health', async () => {
    const { registry } = await load();
    const mk = (agentId: string, status: string) => ({
      agentId,
      timestamp: new Date().toISOString(),
      status,
      tasksCompleted: 1,
      tasksFailed: 0,
      memoryUsageMb: 12,
      cpuUsagePct: 3,
    });
    registry.updateAgentHeartbeat(mk(A1, 'healthy') as any);
    registry.updateAgentHeartbeat(mk(A2, 'degraded') as any);
    registry.updateAgentHeartbeat(mk(A3, 'unhealthy') as any);
    expect(registry.getAgentHeartbeat(A2)!.status).toBe('degraded');
    expect(registry.getAllAgentHeartbeats().filter((h: any) => h.agentId !== PROBE)).toHaveLength(3);
    expect(registry.getSystemHealth()).toEqual({ healthy: 2, degraded: 1, unhealthy: 1, total: 4 }); // includes probe
  });

  it('records daily performance and queries history with a cutoff window', async () => {
    const { registry } = await load();
    const mk = (agentId: string, date: string, revenue: number) => ({
      agentId,
      date,
      revenueUsd: revenue,
      targetUsd: 1000,
      leadsDiscovered: 1,
      leadsQualified: 1,
      opportunitiesCreated: 1,
      quotationsGenerated: 1,
      dealsClosed: 1,
      projectsDelivered: 1,
      avgResponseTimeMs: 100,
      errorRate: 0,
      uptimePct: 100,
    });
    const recent = new Date();
    const recentIso = recent.toISOString().slice(0, 10);
    const dayBefore = new Date(recent.getTime() - 86400000).toISOString().slice(0, 10);
    registry.recordAgentPerformance(mk(A1, '2019-01-01', 1) as any);
    registry.recordAgentPerformance(mk(A1, dayBefore, 2) as any);
    registry.recordAgentPerformance(mk(A1, recentIso, 3) as any);
    registry.recordAgentPerformance(mk(A2, recentIso, 4) as any);

    expect(registry.getAgentPerformance(A1, dayBefore)!.revenueUsd).toBe(2);
    expect(registry.getAgentPerformance(A1, '1999-09-09')).toBeUndefined();

    const history = registry.getAgentPerformanceHistory(A1, 30);
    expect(history.map((p: any) => p.date)).toEqual([dayBefore, recentIso]); // asc, old excluded
    expect(registry.getAgentPerformanceHistory(A2, 30)).toHaveLength(1);
    expect(registry.getAgentPerformanceHistory(A5, 30)).toEqual([]);
  });

  it('exposes capabilities and the default orchestration config', async () => {
    const { registry, types } = await load();
    expect(registry.getAgentCapabilities(A1).map((c: any) => c.name)).toEqual([
      'global-prospecting',
      'lead-scoring',
      'outreach-initiation',
    ]);
    expect(registry.isCapabilityAvailable(A1, 'lead-scoring')).toBe(true);
    expect(registry.isCapabilityAvailable(A1, 'warp-drive')).toBe(false);
    expect(registry.isCapabilityAvailable(A5, 'delivery-tracking')).toBe(true);
    expect(registry.getOrchestrationConfig()).toEqual(types.DEFAULT_ORCHESTRATION_CONFIG);
  });
});

// ---------------------------------------------------------------------------
// registry.ts — full-lifecycle bookkeeping (sessions, heartbeats, performance,
// health) exercised on the final module graph.
// ---------------------------------------------------------------------------
describe('agents/registry.ts (full lifecycle bookkeeping)', () => {
  it('supports an end-to-end agent bookkeeping session', async () => {
    const mods = await load();
    const { registry } = mods;

    const session = registry.registerAgent(A1);
    expect(session.id).toMatch(/^session-/);
    registry.registerAgent(A2);

    registry.updateAgentHeartbeat({
      agentId: A1,
      timestamp: new Date().toISOString(),
      status: 'unhealthy',
      tasksCompleted: 3,
      tasksFailed: 2,
      memoryUsageMb: 42,
      cpuUsagePct: 1,
      lastError: 'late failure',
    } as any);
    registry.updateAgentHeartbeat({
      agentId: A2,
      timestamp: new Date().toISOString(),
      status: 'healthy',
      tasksCompleted: 9,
      tasksFailed: 0,
      memoryUsageMb: 7,
      cpuUsagePct: 2,
    } as any);
    expect(registry.getAgentHeartbeat(A1)!.status).toBe('unhealthy');
    expect(registry.getAllAgentHeartbeats().filter((h: any) => h.agentId !== PROBE)).toHaveLength(2);
    expect(registry.getSystemHealth()).toEqual({ healthy: 2, degraded: 0, unhealthy: 1, total: 3 }); // includes probe

    const today = new Date().toISOString().slice(0, 10);
    registry.recordAgentPerformance({
      agentId: A1,
      date: today,
      revenueUsd: 750,
      targetUsd: 1000,
      leadsDiscovered: 12,
      leadsQualified: 5,
      opportunitiesCreated: 3,
      quotationsGenerated: 2,
      dealsClosed: 1,
      projectsDelivered: 0,
      avgResponseTimeMs: 900,
      errorRate: 0.02,
      uptimePct: 99.5,
    } as any);
    expect(registry.getAgentPerformance(A1, today)!.revenueUsd).toBe(750);
    expect(registry.getAgentPerformanceHistory(A1, 30)).toHaveLength(1);
    expect(registry.getAgentPerformanceHistory(A1, 30)[0].date).toBe(today);

    expect(registry.getAgentCapabilities(A2).length).toBe(3);
    expect(registry.isCapabilityAvailable(A2, 'discovery-conversations')).toBe(true);
    expect(registry.getOrchestrationConfig().maxConcurrentTasks).toBe(50);
    expect(registry.getActiveAgentCount()).toBe(2);

    registry.unregisterAgent(A1);
    registry.unregisterAgent(A2);
    expect(registry.getActiveAgentCount()).toBe(0);
    expect(registry.getAllAgentSessions().every((s: any) => s.status === 'stopped')).toBe(true);
    expect(registry.getAllAgentSessions().some((s: any) => s.agentId === PROBE)).toBe(true);
  });
});
