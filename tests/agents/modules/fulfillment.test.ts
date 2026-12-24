// tests/agents/modules/fulfillment.test.ts — split from the former
// tests/agentsModules.test.ts (zero behavior change; test bodies moved
// verbatim). Covers:
//   server/agents/agent05-fulfillment.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '../../../server/db.ts';
import {
  aiMock,
  day,
  fetchMock,
  getLead,
  nvidiaJsonOnce,
  nvidiaMalformedOnce,
  queuedFor,
  runTask,
  seedLead,
} from './helpers.ts';
import { FulfillmentAgent } from '../../../server/agents/agent05-fulfillment.ts';

// ---------------------------------------------------------------------------
// Mock the NVIDIA AI surface (re-based path for this split module; same factory
// body, referencing the shared helpers mocks). BaseAgent.callNvidia delegates
// to ai.callNvidia. It is replaced with a programmable vi.fn mock; the rest
// of the module keeps its real exports.
// ---------------------------------------------------------------------------
vi.mock('../../../server/ai.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callNvidia: aiMock.callNvidia,
  scoreAndEnrichLead: aiMock.scoreAndEnrichLead,
}));

beforeEach(async () => {
  vi.stubEnv('MONGODB_URI', '');
  vi.stubEnv('MONGODB_DB', '');
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await resetDb();
  // Default NVIDIA response: valid-but-empty JSON object (exercises the
  // "AI answered with nothing useful" path unless a test overrides it).
  aiMock.callNvidia.mockReset();
  aiMock.callNvidia.mockImplementation(async () => ({ text: JSON.stringify({}) }));
  aiMock.scoreAndEnrichLead.mockReset();
  aiMock.scoreAndEnrichLead.mockResolvedValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// Agent 05: Customer Success, Project Fulfillment & Handover
// ---------------------------------------------------------------------------
describe('agent05-fulfillment (FulfillmentAgent)', () => {
  const agent = new FulfillmentAgent();
  let projectSeq = 0;

  const seedProject = async (projectId: string, overrides: Record<string, unknown> = {}) => {
    await agent.remember(
      `project-${projectId}`,
      {
        id: projectId,
        leadId: 1,
        customerName: 'Test Buyer',
        customerCompany: 'Acme GmbH',
        customerEmail: 'buyer@acme.test',
        dealValue: 1234,
        fulfillmentType: 'software-implementation',
        status: 'initiated',
        milestones: [],
        assignedTeam: [],
        createdAt: new Date().toISOString(),
        targetDeliveryDate: day(60),
        ...overrides,
      },
      365,
      ['project'],
    );
    return projectId;
  };

  const recallProject = async (projectId: string) =>
    (await agent.recall(`project-${projectId}`)) as Record<string, any>;

  it('constructs with the agent-05 id', () => {
    expect(agent.agentId).toBe('agent-05-fulfillment');
  });

  it('rejects unknown task types', async () => {
    await expect(runTask(agent, 'party', {})).rejects.toThrow('Unknown task type: party');
  });

  it('starts fulfillment: creates a project record, advances the lead, and queues team assignment', async () => {
    const lead = await seedLead({ stage: 'Won', dealValue: 1234 });
    await runTask(agent, 'start-fulfillment', { leadId: lead.id, dealValue: 1234 });

    const projects = await agent.recallByTags(['project']);
    const project = projects.find((r) => (r.value as Record<string, unknown>).leadId === lead.id)!
      .value as Record<string, any>;
    expect(project.id).toMatch(/^PRJ-\d{8}$/);
    expect(project.status).toBe('initiated');
    expect(project.fulfillmentType).toBe('software-implementation');
    expect(project.dealValue).toBe(1234);
    expect(project.targetDeliveryDate).toBe(day(60));
    expect(project.milestones).toEqual([]);

    const updated = (await getLead(lead.id))!;
    expect(updated.stage).toBe('Fulfillment');
    expect(updated.notes).toContain(`Fulfillment started. Project: ${project.id}`);

    const assignment = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'assign-delivery' && (t.payload.leadId as number) === lead.id,
    );
    expect(assignment).toHaveLength(1);
    expect(assignment[0].payload.projectId).toBe(project.id);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws when starting fulfillment for a missing lead', async () => {
    await expect(runTask(agent, 'start-fulfillment', { leadId: 424242, dealValue: 1 })).rejects.toThrow(
      'Lead 424242 not found',
    );
  });

  it('create-project (detailed planning) is a documented no-op that resolves', async () => {
    await expect(runTask(agent, 'create-project', { projectId: 'PRJ-PLAN' })).resolves.toBeUndefined();
  });

  it('assigns a delivery team and builds the eight-milestone plan', async () => {
    const projectId = await seedProject(`PRJ-A${projectSeq++}`);
    nvidiaJsonOnce({
      team: [
        { role: 'Project Manager', name: 'Sarah Chen', email: 'sarah@playbeat.digital', allocationPct: 50 },
      ],
    });
    await runTask(agent, 'assign-delivery', { leadId: 1, projectId });

    const project = await recallProject(projectId);
    expect(project.status).toBe('assigned');
    expect(project.assignedTeam).toHaveLength(1);
    expect(project.assignedTeam[0].role).toBe('Project Manager');
    expect(project.milestones).toHaveLength(8);
    for (const [i, ms] of (project.milestones as Array<Record<string, unknown>>).entries()) {
      expect(ms.id).toBe(`ms-${i + 1}`);
      expect(ms.status).toBe('pending');
      expect(ms.assigneeRole).toBeTruthy();
    }
    expect((project.milestones as Array<Record<string, unknown>>)[0].name).toBe(
      'Kickoff & Requirements Finalization',
    );

    const tracking = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'track-milestones' && t.payload.projectId === projectId,
    );
    expect(tracking).toHaveLength(1);
  });

  it('team assignment tolerates an empty AI team suggestion', async () => {
    const projectId = await seedProject(`PRJ-B${projectSeq++}`);
    nvidiaMalformedOnce();
    await runTask(agent, 'assign-delivery', { leadId: 1, projectId });
    const project = await recallProject(projectId);
    expect(project.assignedTeam).toEqual([]);
    expect(project.milestones).toHaveLength(8);
  });

  it('throws when assigning delivery for an unknown project', async () => {
    await expect(runTask(agent, 'assign-delivery', { leadId: 1, projectId: 'PRJ-MISSING' })).rejects.toThrow(
      'Project PRJ-MISSING not found',
    );
  });

  it('tracks milestones: sends reminders for due-soon work and escalates overdue work', async () => {
    const projectId = await seedProject(`PRJ-C${projectSeq++}`, {
      milestones: [
        { id: 'ms-1', name: 'Due soon', dueDate: day(2), status: 'pending' },
        { id: 'ms-2', name: 'Overdue', dueDate: day(-5), status: 'pending' },
      ],
    });
    await runTask(agent, 'track-milestones', { projectId });

    const escalations = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'resolve-blocker' && t.payload.projectId === projectId,
    );
    expect(escalations).toHaveLength(1);
    expect(escalations[0].payload).toMatchObject({ projectId, milestoneId: 'ms-2', type: 'overdue' });
    expect(escalations[0].priority).toBe(10);

    const status = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'communicate-status' && t.payload.projectId === projectId,
    );
    expect(status).toHaveLength(1);
    const next = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'track-milestones' && t.payload.projectId === projectId && t.priority === 3,
    );
    expect(next).toHaveLength(1);
  });

  it('milestone tracking is a silent no-op for an unknown project', async () => {
    await expect(runTask(agent, 'track-milestones', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });

  it('communicates a status report with progress, current phase, and next milestone', async () => {
    const projectId = await seedProject(`PRJ-D${projectSeq++}`, {
      milestones: [
        { id: 'ms-1', name: 'Kickoff', dueDate: day(-10), status: 'completed' },
        { id: 'ms-2', name: 'Sprint 1', dueDate: day(3), status: 'in_progress' },
        { id: 'ms-3', name: 'Sprint 2', dueDate: day(20), status: 'pending' },
      ],
    });
    await runTask(agent, 'communicate-status', { projectId });

    const reports = await agent.recallByTags(['communication']);
    const report = reports.find((r) => (r.value as Record<string, unknown>).projectId === projectId)!
      .value as Record<string, any>;
    expect(report.progressPct).toBe(33);
    expect(report.completedMilestones).toBe(1);
    expect(report.totalMilestones).toBe(3);
    expect(report.currentPhase).toBe('Sprint 1');
    expect(report.nextMilestone).toBe('Sprint 2');
    expect(report.budgetStatus).toBe('on-track');
    expect(report.timelineStatus).toBe('on-track');
  });

  it('status reporting on a project with no milestones reports "Not Started" and 0% progress', async () => {
    const projectId = await seedProject(`PRJ-E${projectSeq++}`, { milestones: [] });
    await runTask(agent, 'communicate-status', { projectId });
    const reports = await agent.recallByTags(['communication']);
    const report = reports.find((r) => (r.value as Record<string, unknown>).projectId === projectId)!
      .value as Record<string, any>;
    expect(report.progressPct).toBe(0);
    expect(report.currentPhase).toBe('Not Started');
    expect(report.nextMilestone).toBe('Complete');
  });

  it('status communication is a silent no-op for an unknown project', async () => {
    await expect(runTask(agent, 'communicate-status', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });

  it('resolve-blocker is a documented no-op that resolves', async () => {
    await expect(
      runTask(agent, 'resolve-blocker', { projectId: 'PRJ-X', type: 'overdue' }),
    ).resolves.toBeUndefined();
  });

  it('refuses delivery while milestones are incomplete and completes delivery when all are done', async () => {
    const partialId = await seedProject(`PRJ-F${projectSeq++}`, {
      milestones: [
        { id: 'ms-1', name: 'Kickoff', dueDate: day(-1), status: 'completed' },
        { id: 'ms-2', name: 'Build', dueDate: day(5), status: 'pending' },
      ],
    });
    await runTask(agent, 'deliver-project', { projectId: partialId });
    let project = await recallProject(partialId);
    expect(project.status).toBe('initiated'); // not delivered

    const doneId = await seedProject(`PRJ-G${projectSeq++}`, {
      milestones: [{ id: 'ms-1', name: 'Kickoff', dueDate: day(-20), status: 'completed' }],
    });
    await runTask(agent, 'deliver-project', { projectId: doneId });
    project = await recallProject(doneId);
    expect(project.status).toBe('delivered');
    expect(project.deliveredAt).toBeTruthy();
    expect(project.deliverables).toHaveLength(4);
    expect((project.deliverables as Array<Record<string, unknown>>)[0]).toMatchObject({
      name: 'Source Code Repository',
      type: 'github',
    });

    const acceptance = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'obtain-acceptance' && t.payload.projectId === doneId,
    );
    expect(acceptance).toHaveLength(1);
  });

  it('delivery is a silent no-op for an unknown project', async () => {
    await expect(runTask(agent, 'deliver-project', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });

  it('records customer acceptance and queues project closure', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99); // > 0.2 → accepted
    const projectId = await seedProject(`PRJ-H${projectSeq++}`, { status: 'delivered' });
    await runTask(agent, 'obtain-acceptance', { projectId });

    const project = await recallProject(projectId);
    expect(project.status).toBe('accepted');
    expect(project.acceptedAt).toBeTruthy();
    const closing = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'close-project' && t.payload.projectId === projectId,
    );
    expect(closing).toHaveLength(1);
  });

  it('handles acceptance rejection: revision needed and a blocker queued', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.01); // ≤ 0.2 → rejected
    const projectId = await seedProject(`PRJ-I${projectSeq++}`, { status: 'delivered' });
    await runTask(agent, 'obtain-acceptance', { projectId });

    const project = await recallProject(projectId);
    expect(project.status).toBe('revision_needed');
    const blockers = await queuedFor(
      'agent-05-fulfillment',
      (t) => t.type === 'resolve-blocker' && t.payload.projectId === projectId,
    );
    expect(blockers).toHaveLength(1);
    expect(blockers[0].payload.type).toBe('acceptance_rejected');
  });

  it('acceptance handling is a silent no-op for an unknown project', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    await expect(runTask(agent, 'obtain-acceptance', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });

  it('closes the project: closed_won status plus a recorded satisfaction survey', async () => {
    const projectId = await seedProject(`PRJ-J${projectSeq++}`, { status: 'accepted' });
    await runTask(agent, 'close-project', { projectId });

    const project = await recallProject(projectId);
    expect(project.status).toBe('closed_won');
    expect(project.closedAt).toBeTruthy();

    const satisfaction = await agent.recallByTags(['satisfaction']);
    const survey = satisfaction.find((r) => (r.value as Record<string, unknown>).projectId === projectId)!
      .value as Record<string, any>;
    expect(survey.score).toBeGreaterThanOrEqual(8);
    expect(survey.score).toBeLessThanOrEqual(10);
    expect(survey.customerCompany).toBe('Acme GmbH');
  });

  it('project closure is a silent no-op for an unknown project', async () => {
    await expect(runTask(agent, 'close-project', { projectId: 'PRJ-MISSING' })).resolves.toBeUndefined();
  });
});
