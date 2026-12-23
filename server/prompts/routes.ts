// server/prompts/routes.ts — Express routes for AI prompt versioning, evaluation, rollout, and rollback.

import type { Express } from 'express';
import { z } from 'zod';
import { validate } from '../validation.ts';
import { PromptService } from './service.ts';
import type { PromptRolloutStatus, PromptStatus } from './types.ts';

/** Schemas shared across prompt routes. */

const promptKeyParam = z.object({
  key: z.string().min(1, 'Prompt key is required.'),
});

const rolloutTargetParam = z.object({
  target: z.string().min(1, 'Rollout target is required.'),
});

const versionStatusParams = z.object({
  key: z.string().min(1, 'Prompt key is required.'),
  version: z
    .string()
    .regex(/^\d+$/, 'Version must be a positive integer.')
    .transform((val) => parseInt(val, 10)),
});

const createPromptBody = z
  .object({
    key: z.string().min(1, 'Key is required.').max(100),
    name: z.string().min(1, 'Name is required.').max(200),
    description: z.string().max(1000).optional(),
  })
  .strict();

const createVersionBody = z
  .object({
    system_prompt: z.string().max(10000).optional(),
    user_template: z.string().max(10000).optional(),
    variables: z.array(z.string()).optional(),
    model: z.string().min(1, 'Model is required.').max(200),
    params: z.record(z.string(), z.unknown()).default({}),
    created_by: z.string().min(1).default('admin'),
    status: z.enum(['draft', 'proposed', 'active', 'archived']).optional(),
  })
  .strict();

const setVersionStatusBody = z
  .object({
    status: z.enum(['draft', 'proposed', 'active', 'archived']),
  })
  .strict();

const createEvalBody = z
  .object({
    version: z.number().int().positive(),
    dataset_id: z.string().min(1, 'Dataset ID is required.'),
    passed: z.boolean(),
    score: z.number().min(0).max(1),
    details: z.record(z.string(), z.unknown()).default({}),
    baseline_version: z.number().int().positive().optional(),
  })
  .strict();

const createRolloutBody = z
  .object({
    prompt_key: z.string().min(1, 'Prompt key is required.'),
    version: z.number().int().positive(),
    target: z.string().min(1, 'Target is required.'),
    pct: z.number().int().min(0).max(100).default(0),
    status: z.enum(['paused', 'active', 'completed', 'rolled-back']).default('paused'),
  })
  .strict();

const updateRolloutBody = z
  .object({
    pct: z.number().int().min(0).max(100).optional(),
    status: z.enum(['paused', 'active', 'completed', 'rolled-back']).optional(),
    rolled_back_to: z.number().int().positive().optional(),
    reason: z.string().max(1000).optional(),
  })
  .strict();

const rollbackBody = z
  .object({
    reason: z.string().min(1, 'Reason is required.').max(1000),
  })
  .strict();

export function registerPromptRoutes(app: Express, service: PromptService): void {
  // ---- Prompts ----

  app.get('/api/ai/prompts', async (_req, res) => {
    const prompts = await service.listPrompts();
    return res.json({ prompts });
  });

  app.post('/api/ai/prompts', validate('body', createPromptBody), async (req, res) => {
    const { key, name, description } = req.validated!.body as {
      key: string;
      name: string;
      description?: string;
    };
    try {
      const result = await service.createPrompt({ key, name, description });
      return res.status(201).json(result);
    } catch (err: any) {
      return res.status(409).json({ error: err?.message || 'Failed to create prompt.' });
    }
  });

  app.get('/api/ai/prompts/:key', validate('params', promptKeyParam), async (req, res) => {
    const { key } = req.validated!.params as { key: string };
    const prompt = await service.getPrompt(key);
    if (!prompt) {
      return res.status(404).json({ error: 'Prompt not found.' });
    }
    return res.json({ prompt });
  });

  // ---- Versions ----

  app.get('/api/ai/prompts/:key/versions', validate('params', promptKeyParam), async (req, res) => {
    const { key } = req.validated!.params as { key: string };
    const versions = await service.listVersions(key);
    return res.json({ versions });
  });

  app.post(
    '/api/ai/prompts/:key/versions',
    validate('params', promptKeyParam),
    validate('body', createVersionBody),
    async (req, res) => {
      const { key } = req.validated!.params as { key: string };
      const body = req.validated!.body as {
        system_prompt?: string;
        user_template?: string;
        variables?: string[];
        model: string;
        params: Record<string, unknown>;
        created_by: string;
        status?: 'draft' | 'proposed' | 'active' | 'archived';
      };
      try {
        const version = await service.createVersion({
          prompt_key: key,
          system_prompt: body.system_prompt,
          user_template: body.user_template,
          variables: body.variables,
          model: body.model,
          params: body.params,
          created_by: body.created_by,
          status: body.status,
        });
        return res.status(201).json({ version });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to create version.' });
      }
    },
  );

  app.post(
    '/api/ai/prompts/:key/versions/:version/status',
    validate('params', versionStatusParams),
    validate('body', setVersionStatusBody),
    async (req, res) => {
      const { key, version } = req.validated!.params as { key: string; version: number };
      const { status } = req.validated!.body as { status: PromptStatus };
      try {
        const updated = await service.setVersionStatus(key, version, status);
        if (!updated) {
          return res.status(404).json({ error: 'Version not found.' });
        }
        return res.json({ version: updated });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to update version status.' });
      }
    },
  );

  // ---- Evals ----

  app.post(
    '/api/ai/prompts/:key/evaluate',
    validate('params', promptKeyParam),
    validate('body', createEvalBody),
    async (req, res) => {
      const { key } = req.validated!.params as { key: string };
      const body = req.validated!.body as {
        version: number;
        dataset_id: string;
        passed: boolean;
        score: number;
        details: Record<string, unknown>;
        baseline_version?: number;
      };
      try {
        const evalRow = await service.createEval({
          prompt_key: key,
          version: body.version,
          dataset_id: body.dataset_id,
          passed: body.passed,
          score: body.score,
          details: body.details,
          baseline_version: body.baseline_version,
        });
        return res.status(201).json({ eval: evalRow });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to create evaluation.' });
      }
    },
  );

  app.get('/api/ai/prompts/:key/evals', validate('params', promptKeyParam), async (req, res) => {
    const { key } = req.validated!.params as { key: string };
    const evals = await service.listEvals(key);
    return res.json({ evals });
  });

  // ---- Rollouts ----

  app.post('/api/ai/prompts/rollout', validate('body', createRolloutBody), async (req, res) => {
    const body = req.validated!.body as {
      prompt_key: string;
      version: number;
      target: string;
      pct: number;
      status: PromptRolloutStatus;
    };
    try {
      const rollout = await service.createRollout({
        prompt_key: body.prompt_key,
        version: body.version,
        target: body.target,
        pct: body.pct,
        status: body.status,
      });
      return res.status(201).json({ rollout });
    } catch (err: any) {
      return res.status(409).json({ error: err?.message || 'Failed to create rollout.' });
    }
  });

  app.patch(
    '/api/ai/prompts/rollout/:target',
    validate('params', rolloutTargetParam),
    validate('body', updateRolloutBody),
    async (req, res) => {
      const { target } = req.validated!.params as { target: string };
      const body = req.validated!.body as {
        pct?: number;
        status?: PromptRolloutStatus;
        rolled_back_to?: number;
        reason?: string;
      };
      try {
        const updated = await service.updateRollout(target, body);
        if (!updated) {
          return res.status(404).json({ error: 'Rollout not found.' });
        }
        return res.json({ rollout: updated });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to update rollout.' });
      }
    },
  );

  app.post(
    '/api/ai/prompts/rollback/:target',
    validate('params', rolloutTargetParam),
    validate('body', rollbackBody),
    async (req, res) => {
      const { target } = req.validated!.params as { target: string };
      const { reason } = req.validated!.body as { reason: string };
      try {
        const rolled = await service.rollback(target, reason);
        if (!rolled) {
          return res.status(404).json({ error: 'Rollout not found.' });
        }
        return res.json({ rollout: rolled });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || 'Failed to roll back.' });
      }
    },
  );

  // ---- Active version resolution ----

  app.get('/api/ai/prompts/active/:key', validate('params', promptKeyParam), async (req, res) => {
    const { key } = req.validated!.params as { key: string };
    const { target } = req.query;
    const version = await service.resolveActive(key, typeof target === 'string' ? target : undefined);
    return res.json({ active: version ?? null });
  });
}
