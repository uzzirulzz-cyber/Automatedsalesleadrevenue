import type { Express } from 'express';
import { appendAudit, loadDb, saveDb } from '../db.ts';
import { draftWhatsAppReply, generateExecutiveInsights, scoreAndEnrichLead } from '../ai.ts';
import { PromptStore, PromptService } from '../prompts.ts';
import { validate } from '../validation.ts';
import { aiDraftReplyBody, aiScoreLeadParams } from '../schemas/ai.ts';
import type { RouteContext } from './context.ts';

/**
 * Server-side Gemini AI routes. Handlers extracted verbatim from the former
 * createApp() in server.ts.
 */
export function registerAiRoutes(app: Express, ctx: RouteContext): void {
  app.post('/api/ai/insights', async (_req, res) => {
    const base = await loadDb();
    const eco = await ctx.fetchEcosystemCached(false);
    const merged = ctx.mergeIntoState(base, eco);
    const promptStore = new PromptStore(ctx.salesEnv?.DB ?? null);
    const promptService = new PromptService(promptStore);
    const result = await generateExecutiveInsights(merged, {
      promptTarget: 'insights_target',
      resolvePrompt: async (target) => {
        const version = await promptService.resolveActive('ai_executive_insights', target);
        return version?.system_prompt ?? null;
      },
    });
    if (result.error) {
      return res.status(result.statusCode || 502).json({ error: result.error });
    }
    appendAudit(base, 'PlayBeat AI', 'Generated live Gemini executive intelligence report');
    const saved = await saveDb(base);
    return res.json({ report: result.report, state: ctx.mergeIntoState(saved, eco) });
  });

  app.post('/api/ai/score-lead/:id', validate('params', aiScoreLeadParams), async (req, res) => {
    const { id } = req.validated!.params as { id: number };
    const base = await loadDb();
    const eco = await ctx.fetchEcosystemCached(false);
    const merged = ctx.mergeIntoState(base, eco);
    const targetLead = merged.leads.find((l) => l.id === id);
    if (!targetLead) {
      return res.status(404).json({ error: 'Lead not found.' });
    }
    const promptStore = new PromptStore(ctx.salesEnv?.DB ?? null);
    const promptService = new PromptService(promptStore);
    const result = await scoreAndEnrichLead(targetLead, {
      promptTarget: 'score_lead_target',
      resolvePrompt: async (target) => {
        const version = await promptService.resolveActive('ai_score_lead', target);
        return version?.system_prompt ?? null;
      },
    });
    if (result.error) {
      return res.status(result.statusCode || 502).json({ error: result.error });
    }
    const updatedLead = {
      ...targetLead,
      score: result.score ?? targetLead.score,
      // AI scoring is an assessment, not contact verification.
      notes: result.nextAction
        ? `${targetLead.notes ? `${targetLead.notes} | ` : ''}AI Next Action: ${result.nextAction}`
        : targetLead.notes,
    };
    const localIdx = base.leads.findIndex((l) => l.id === id);
    if (localIdx >= 0) {
      base.leads[localIdx] = updatedLead;
    } else {
      base.leads.unshift(updatedLead);
    }
    appendAudit(base, 'PlayBeat AI', `Scored lead ${updatedLead.name}: ${updatedLead.score}/100`);
    const saved = await saveDb(base);
    return res.json({
      state: ctx.mergeIntoState(saved, eco),
      rationale: result.rationale,
      nextAction: result.nextAction,
      score: updatedLead.score,
    });
  });

  app.post('/api/ai/draft-reply', validate('body', aiDraftReplyBody), async (req, res) => {
    const { chatId } = req.validated!.body as { chatId: number };
    const state = await loadDb();
    const chat = state.chats.find((c) => c.id === chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Chat not found.' });
    }
    const promptStore = new PromptStore(ctx.salesEnv?.DB ?? null);
    const promptService = new PromptService(promptStore);
    const result = await draftWhatsAppReply(chat.from, chat.company, chat.msgs, {
      promptTarget: 'draft_reply_target',
      resolvePrompt: async (target) => {
        const version = await promptService.resolveActive('ai_draft_reply', target);
        return version?.system_prompt ?? null;
      },
    });
    if (result.error) {
      return res.status(result.statusCode || 502).json({ error: result.error });
    }
    return res.json({ reply: result.reply });
  });
}
