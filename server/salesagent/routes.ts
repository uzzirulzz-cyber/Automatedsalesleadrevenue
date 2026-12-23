// server/salesagent/routes.ts — sales agent HTTP API routes
// Extracted from server/salesagent.ts (Phase 1: module separation)

import type { Env } from './types.ts';
import { bySku, getCatalog, loadCatalog } from './catalog.ts';
import { scoreLead } from './scoring.ts';
import { markSent } from './sending.ts';
import { checkPayment } from './payments.ts';
import { buildReport, eveningCycle, morningCycle } from './report.ts';
import { dayOf, log, nowIso, scalar, uid } from './queue.ts';
import { LEVEL } from './scoring.ts';

const safeEq = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i += 1) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
};

const authed = (req: any, env: Env): boolean => {
  const h: string = req?.headers?.authorization || req?.headers?.Authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  return !!env?.ADMIN_TOKEN && safeEq(t, env.ADMIN_TOKEN);
};

async function body<T = any>(req: any): Promise<T> {
  try {
    if (req?.body !== undefined) return req.body as T;
    if (typeof req?.json === 'function') return (await req.json()) as T;
    return {} as T;
  } catch {
    return {} as T;
  }
}

const DISCOUNT_LIMIT: Record<string, number> = { Basic: 10, Professional: 12, Enterprise: 15 };

async function makeQuote(env: Env, b: any) {
  const lead = await env.DB.prepare('SELECT * FROM leads WHERE id=?').bind(b.lead_id).first<any>();
  if (!lead) return { error: 'lead not found' };
  if (lead.do_not_contact) return { error: 'lead is do_not_contact' };
  const p = bySku(b.sku);
  if (!p || !p.price || !p.floor) return { error: 'unknown sku' };
  const d = Number(b.discount_pct || 0);
  if (d < 0) return { error: 'negative discount' };
  const limit = DISCOUNT_LIMIT[p.tier] ?? 0;
  const price = Math.round(p.price * (1 - d / 100) * 100) / 100;
  const breaches: string[] = [];
  if (d > limit) breaches.push(`discount ${d}% exceeds ${p.tier} limit ${limit}%`);
  if (price < p.floor) breaches.push(`price $${price} below floor $${p.floor}`);
  if (breaches.length && !String(b.override_ref || '').trim())
    return { error: 'blocked by pricing rules — owner approval reference required (override_ref)', breaches };
  const day = dayOf().replace(/-/g, '');
  const seq = (await scalar(env, 'SELECT COUNT(*) n FROM quotes WHERE reference LIKE ?', `PB-${day}-%`)) + 1;
  const ref = `PB-${day}-${String(seq).padStart(3, '0')}`;
  const id = uid('Q');
  await env.DB.prepare(
    'INSERT INTO quotes (id,lead_id,sku,list_price,discount_pct,price,floor,override_ref,reference,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  )
    .bind(id, lead.id, p.sku, p.price, d, price, p.floor, b.override_ref || null, ref, nowIso())
    .run();
  await log(env, 'quote_issued', id, LEVEL.LOGGED, {
    sku: p.sku,
    price,
    ref,
    override: b.override_ref || null,
  });
  return {
    quote_id: id,
    reference: ref,
    sku: p.sku,
    product: p.name,
    price_usd: price,
    delivery: p.delivery,
    support: p.support,
    payment: {
      network: 'TRON (TRC-20) ONLY',
      token: 'USDT',
      address: env.USDT_ADDRESS,
      send_exactly: price.toFixed(2),
      reference: ref,
    },
    note: 'Quote is a draft until the owner sends it; mark sent via POST /api/quotes/:id/sent.',
    breaches,
  };
}

export async function registerSalesAgentRoutes(app: any, env: Env) {
  await loadCatalog(); // load catalog on startup

  // Health
  app.get('/api/sales/health', async (_req: any, res: any) => res.json({ ok: true, ts: nowIso() }));

  // Leads
  app.post('/api/sales/leads', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const b: any = await body(req);
    const items = Array.isArray(b) ? b : [b];
    const ids: string[] = [];
    for (const l of items) {
      if (!l.business) continue;
      if (l.primary_sku && !bySku(l.primary_sku))
        return res.status(400).json({ error: `unknown sku ${l.primary_sku}` });
      const id = l.id || uid('PB-L');
      await env.DB.prepare(
        `INSERT OR REPLACE INTO leads (id,business,industry,country,website,channel,email,decision_name,decision_role,primary_sku,observation,source_urls,expected_value,stage,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,COALESCE((SELECT created_at FROM leads WHERE id=?),?))`,
      )
        .bind(
          id,
          l.business,
          l.industry || null,
          l.country || null,
          l.website || null,
          l.channel || null,
          l.email || null,
          l.decision_name || null,
          l.decision_role || null,
          l.primary_sku || null,
          l.observation || null,
          l.source_urls || null,
          l.expected_value || 0,
          'Researched',
          id,
          nowIso(),
        )
        .run();
      ids.push(id);
    }
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(nowIso(), dayOf(), 'leads_upserted', null, 1, JSON.stringify(ids))
      .run();
    return res.json({ ids });
  });

  app.get('/api/sales/leads', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    return res.json((await env.DB.prepare('SELECT * FROM leads ORDER BY score DESC').all()).results);
  });

  app.post('/api/sales/leads/:id/score', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const lead = await env.DB.prepare('SELECT * FROM leads WHERE id=?').bind(req.params.id).first<any>();
    if (!lead) return res.status(404).json({ error: 'not found' });
    const r = scoreLead(lead, await body(req));
    await env.DB.prepare(
      "UPDATE leads SET score=?, score_detail=?, stage=? WHERE id=? AND stage IN ('New prospect','Researched','Qualified','Priority','Nurture','Archive')",
    )
      .bind(r.total, JSON.stringify(r.detail), r.stage, lead.id)
      .run();
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(nowIso(), dayOf(), 'lead_scored', lead.id, 1, JSON.stringify(r))
      .run();
    return res.json(r);
  });

  app.post('/api/sales/leads/:id/verify-observation', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    await env.DB.prepare('UPDATE leads SET observation_verified=1 WHERE id=?').bind(req.params.id).run();
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(nowIso(), dayOf(), 'observation_verified', req.params.id, 2, '')
      .run();
    return res.json({ ok: true });
  });

  app.post('/api/sales/leads/:id/opt-out', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    await env.DB.prepare("UPDATE leads SET do_not_contact=1, stage='Archive' WHERE id=?")
      .bind(req.params.id)
      .run();
    await env.DB.prepare(
      "UPDATE outreach SET status='rejected' WHERE lead_id=? AND status IN ('draft','approved')",
    )
      .bind(req.params.id)
      .run();
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(nowIso(), dayOf(), 'opt_out', req.params.id, 2, 'do_not_contact set')
      .run();
    return res.json({ ok: true });
  });

  // Outreach queue
  app.get('/api/sales/queue', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    return res.json(
      (
        await env.DB.prepare(
          "SELECT o.*, l.business, l.score, l.observation_verified FROM outreach o JOIN leads l ON l.id=o.lead_id WHERE o.status IN ('draft','approved') ORDER BY l.score DESC",
        ).all()
      ).results,
    );
  });

  app.post('/api/sales/outreach/:id/approve', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const o = await env.DB.prepare('SELECT * FROM outreach WHERE id=?').bind(req.params.id).first<any>();
    if (!o) return res.status(404).json({ error: 'not found' });
    const b: any = await body(req);
    if (b.body) await env.DB.prepare('UPDATE outreach SET body=? WHERE id=?').bind(b.body, o.id).run();
    await env.DB.prepare(
      "UPDATE outreach SET status='approved', approved_at=?, confirm_level=2 WHERE id=? AND status='draft'",
    )
      .bind(nowIso(), o.id)
      .run();
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(nowIso(), dayOf(), 'outreach_approved', o.id, 2, '')
      .run();
    return res.json({ ok: true });
  });

  app.post('/api/sales/outreach/:id/reject', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    await env.DB.prepare("UPDATE outreach SET status='rejected' WHERE id=?").bind(req.params.id).run();
    return res.json({ ok: true });
  });

  app.post('/api/sales/outreach/:id/mark-sent', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const o = await env.DB.prepare('SELECT * FROM outreach WHERE id=?').bind(req.params.id).first<any>();
    if (!o) return res.status(404).json({ error: 'not found' });
    if (o.status !== 'approved')
      return res.status(400).json({ error: 'only approved drafts can be marked sent' });
    await markSent(env, o.id, 2, null);
    return res.json({ ok: true });
  });

  // Replies
  app.post('/api/sales/replies', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const b: any = await body(req);
    if (!b.lead_id) return res.status(400).json({ error: 'lead_id required' });
    await env.DB.prepare('INSERT INTO replies (id,lead_id,received_at,summary,interest) VALUES (?,?,?,?,?)')
      .bind(uid('RPL'), b.lead_id, nowIso(), b.summary || '', b.interest || 'unknown')
      .run();
    await env.DB.prepare(
      "UPDATE leads SET last_replied=?, stage=CASE WHEN ?='interested' THEN 'Interested' ELSE stage END WHERE id=?",
    )
      .bind(nowIso(), b.interest || '', b.lead_id)
      .run();
    if (b.interest === 'opt_out') {
      await env.DB.prepare("UPDATE leads SET do_not_contact=1, stage='Archive' WHERE id=?")
        .bind(b.lead_id)
        .run();
      await env.DB.prepare(
        "UPDATE outreach SET status='rejected' WHERE lead_id=? AND status IN ('draft','approved')",
      )
        .bind(b.lead_id)
        .run();
    }
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(nowIso(), dayOf(), 'reply_logged', b.lead_id, 2, b.interest || 'unknown')
      .run();
    return res.json({ ok: true });
  });

  app.post('/api/sales/replies/:id/handled', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    await env.DB.prepare('UPDATE replies SET handled=1 WHERE id=?').bind(req.params.id).run();
    return res.json({ ok: true });
  });

  // Quotes
  app.post('/api/sales/quotes', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const r: any = await makeQuote(env, await body(req));
    return r.error ? res.status(422).json(r) : res.json(r);
  });

  app.post('/api/sales/quotes/:id/sent', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    await env.DB.prepare("UPDATE quotes SET status='sent', sent_at=? WHERE id=? AND status='issued'")
      .bind(nowIso(), req.params.id)
      .run();
    await env.DB.prepare(
      "UPDATE leads SET stage='Payment pending' WHERE id=(SELECT lead_id FROM quotes WHERE id=?)",
    )
      .bind(req.params.id)
      .run();
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(nowIso(), dayOf(), 'quote_sent', req.params.id, 2, '')
      .run();
    return res.json({ ok: true });
  });

  // Payments
  app.post('/api/sales/payments', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const b: any = await body(req);
    const q = await env.DB.prepare('SELECT * FROM quotes WHERE reference=? OR id=?')
      .bind(b.reference || '', b.quote_id || '')
      .first<any>();
    if (!q) return res.status(404).json({ error: 'quote/reference not found' });
    const txid = String(b.txid || '')
      .trim()
      .toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(txid))
      return res.status(400).json({ error: 'txid must be a 64-hex TRON hash — screenshots are never proof' });
    try {
      await env.DB.prepare(
        'INSERT INTO payments (id,quote_id,reference,txid,amount_expected,created_at) VALUES (?,?,?,?,?,?)',
      )
        .bind(uid('PAY'), q.id, q.reference, txid, q.price, nowIso())
        .run();
    } catch {
      return res.status(409).json({ error: 'this txid is already registered against a payment' });
    }
    const row = await env.DB.prepare('SELECT id FROM payments WHERE txid=?').bind(txid).first<any>();
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(nowIso(), dayOf(), 'payment_claimed', row.id, 0, { txid, reference: q.reference })
      .run();
    return res.json(await checkPayment(env, row.id));
  });

  app.get('/api/sales/payments', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    return res.json((await env.DB.prepare('SELECT * FROM payments ORDER BY created_at DESC').all()).results);
  });

  // Sales delivery
  app.post('/api/sales/sales/:id/delivery', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const b: any = await body(req);
    const st = ['started', 'in_progress', 'delivered'].includes(b.status) ? b.status : 'in_progress';
    await env.DB.prepare(
      "UPDATE sales SET delivery_status=?, delivered_at=CASE WHEN ?='delivered' THEN ? ELSE delivered_at END, owner_confirmed_delivery=CASE WHEN ?='delivered' THEN 1 ELSE owner_confirmed_delivery END WHERE id=?",
    )
      .bind(st, st, nowIso(), st, req.params.id)
      .run();
    if (st === 'delivered')
      await env.DB.prepare(
        "UPDATE leads SET stage='Delivered' WHERE id=(SELECT lead_id FROM sales WHERE id=?)",
      )
        .bind(req.params.id)
        .run();
    return res.json({ ok: true });
  });

  // Cycle + report
  app.post('/api/sales/cycle/morning', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    return res.json(await morningCycle(env));
  });

  app.post('/api/sales/cycle/evening', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const r = await eveningCycle(env);
    return res.json(r.data);
  });

  app.get('/api/sales/report', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    const day = req.query.date || dayOf();
    const r = await buildReport(env, day);
    if (req.query.format === 'json') return res.json(r.data);
    return res.type('text/markdown; charset=utf-8').send(r.markdown);
  });

  app.get('/api/sales/catalog', async (req: any, res: any) => {
    if (!authed(req, env)) return res.status(401).json({ error: 'unauthorized' });
    return res.json(getCatalog());
  });
}
