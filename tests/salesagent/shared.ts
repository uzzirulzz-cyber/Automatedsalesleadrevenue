// tests/salesagent/shared.ts — shared test infrastructure extracted from
// tests/salesagent.test.ts. WRITE-TESTS-ONLY artifact: no source files are modified.
import { afterAll, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { initSalesAgentTables, registerSalesAgentRoutes } from '../../server/salesagent.ts';

export type Row = Record<string, any>;

export const ADMIN_TOKEN = 'test-admin-token';
export const auth = { Authorization: `Bearer ${ADMIN_TOKEN}` };
export const USDT_ADDRESS = 'TGTiqyvzVeJ2epbcugsY5o2YdbAX6k4M59'; // value from wrangler.toml
export const USDT_TRC20_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
export const SITE_URL = 'https://playbeat.digital';

export const nowIso = () => new Date().toISOString();
export const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Fake D1: prepare/bind/first/all/run/exec backed by Maps, plus a handler per
// exact SQL statement used by server/salesagent.ts.
// ---------------------------------------------------------------------------
export class FakeD1 {
  leads = new Map<string, Row>();
  outreach = new Map<string, Row>();
  replies = new Map<string, Row>();
  quotes = new Map<string, Row>();
  payments = new Map<string, Row>();
  sales = new Map<string, Row>();
  reports = new Map<string, Row>();
  events = new Map<number, Row>();
  eventSeq = 0;

  async exec() {
    return { success: true };
  }

  prepare(sql: string): any {
    const db = this;
    let params: unknown[] = [];
    const stmt: any = {
      bind(...values: unknown[]) {
        params = values;
        return stmt;
      },
      async first() {
        return db.execute(sql, params)[0] ?? null;
      },
      async all() {
        return { results: db.execute(sql, params), success: true };
      },
      async run() {
        db.execute(sql, params);
        return { success: true };
      },
    };
    return stmt;
  }

  execute(rawSql: string, p: unknown[]): Row[] {
    const sql = rawSql.replace(/\s+/g, ' ').trim().toLowerCase();
    for (const [pattern, handler] of HANDLERS) {
      if (pattern.test(sql)) return handler(this, p as any[]);
    }
    throw new Error(`FakeD1: unhandled SQL: ${rawSql}`);
  }
}

export const allRows = (m: Map<string, Row> | Map<number, Row>) => [...m.values()];
export const countRow = (n: number): Row[] => [{ n }];
export const sumRow = (rows: Row[], col: string): Row[] => [
  { n: rows.reduce((a, r) => a + (Number(r[col]) || 0), 0) },
];
export const sentLeadIds = (db: FakeD1) =>
  new Set(
    allRows(db.outreach)
      .filter((o) => o.status === 'sent')
      .map((o) => o.lead_id),
  );
export const firstKindLeadIds = (db: FakeD1) =>
  new Set(
    allRows(db.outreach)
      .filter((o) => o.kind === 'first')
      .map((o) => o.lead_id),
  );
export const minFirstSentAt = (db: FakeD1, leadId: string) => {
  const times = allRows(db.outreach)
    .filter((o) => o.lead_id === leadId && o.kind === 'first' && o.status === 'sent')
    .map((o) => String(o.sent_at))
    .sort();
  return times[0] ?? null;
};
export const outreachKindCount = (db: FakeD1, leadId: string, kind: string) =>
  allRows(db.outreach).filter((o) => o.lead_id === leadId && o.kind === kind).length;

type Handler = (db: FakeD1, p: any[]) => Row[];
export const HANDLERS: Array<[RegExp, Handler]> = [
  [/^create (table|index)/, () => []],

  // ---- events ----
  [
    /^insert into events \(ts,day,type,ref,confirm_level,detail\)/,
    (db, p) => {
      db.eventSeq += 1;
      db.events.set(db.eventSeq, {
        id: db.eventSeq,
        ts: p[0],
        day: p[1],
        type: p[2],
        ref: p[3],
        confirm_level: p[4],
        detail: p[5],
      });
      return [];
    },
  ],
  [
    /^select count\(\*\) n from events where day=\? and type='site_check'/,
    (db, p) =>
      countRow(
        allRows(db.events).filter(
          (e) =>
            e.day === p[0] && e.type === 'site_check' && e.confirm_level === 3 && e.detail === 'HTTP 200',
        ).length,
      ),
  ],

  // ---- reports ----
  [
    /^insert or replace into reports \(day,markdown,json,created_at\)/,
    (db, p) => {
      db.reports.set(String(p[0]), { day: p[0], markdown: p[1], json: p[2], created_at: p[3] });
      return [];
    },
  ],

  // ---- leads: upsert (INSERT OR REPLACE ... COALESCE(created_at)) ----
  [
    /^insert or replace into leads \(id,business/,
    (db, p) => {
      const prev = db.leads.get(String(p[0]));
      db.leads.set(String(p[0]), {
        id: p[0],
        business: p[1],
        industry: p[2],
        country: p[3],
        website: p[4],
        channel: p[5],
        email: p[6],
        decision_name: p[7],
        decision_role: p[8],
        primary_sku: p[9],
        score: 0,
        score_detail: null,
        stage: 'Researched',
        do_not_contact: 0,
        observation: p[10],
        observation_verified: 0,
        source_urls: p[11],
        expected_value: p[12] ?? 0,
        last_contacted: null,
        last_replied: null,
        next_follow_up: null,
        notes: null,
        created_at: prev?.created_at ?? p[14],
      });
      return [];
    },
  ],

  // ---- leads: updates ----
  [
    /^update leads set score=\?, score_detail=\?, stage=\?/,
    (db, p) => {
      const row = db.leads.get(String(p[3]));
      if (
        row &&
        ['New prospect', 'Researched', 'Qualified', 'Priority', 'Nurture', 'Archive'].includes(row.stage)
      ) {
        row.score = p[0];
        row.score_detail = p[1];
        row.stage = p[2];
      }
      return [];
    },
  ],
  [
    /^update leads set observation_verified=1 where id=\?$/,
    (db, p) => {
      const row = db.leads.get(String(p[0]));
      if (row) row.observation_verified = 1;
      return [];
    },
  ],
  [
    /^update leads set do_not_contact=1, stage='archive' where id=\?$/,
    (db, p) => {
      const row = db.leads.get(String(p[0]));
      if (row) {
        row.do_not_contact = 1;
        row.stage = 'Archive';
      }
      return [];
    },
  ],
  [
    /^update leads set last_replied=\?, stage=case when \?='interested'/,
    (db, p) => {
      const row = db.leads.get(String(p[2]));
      if (row) {
        row.last_replied = p[0];
        if (p[1] === 'interested') row.stage = 'Interested';
      }
      return [];
    },
  ],
  [
    /^update leads set stage='contacted', last_contacted=\?/,
    (db, p) => {
      const row = db.leads.get(String(p[1]));
      if (row && ['Researched', 'Qualified', 'Priority', 'New prospect'].includes(row.stage)) {
        row.stage = 'Contacted';
        row.last_contacted = p[0];
      }
      return [];
    },
  ],
  [
    /^update leads set last_contacted=\? where id=\?$/,
    (db, p) => {
      const row = db.leads.get(String(p[1]));
      if (row) row.last_contacted = p[0];
      return [];
    },
  ],
  [
    /^update leads set stage='payment pending'/,
    (db, p) => {
      const q = db.quotes.get(String(p[0]));
      const row = q ? db.leads.get(String(q.lead_id)) : null;
      if (row) row.stage = 'Payment pending';
      return [];
    },
  ],
  [
    /^update leads set stage='delivery in progress' where id=\?$/,
    (db, p) => {
      const row = db.leads.get(String(p[0]));
      if (row) row.stage = 'Delivery in progress';
      return [];
    },
  ],
  [
    /^update leads set stage='delivered' where id=\(select lead_id from sales/,
    (db, p) => {
      const s = db.sales.get(String(p[0]));
      const row = s ? db.leads.get(String(s.lead_id)) : null;
      if (row) row.stage = 'Delivered';
      return [];
    },
  ],

  // ---- leads: selects ----
  [
    /^select \* from leads order by score desc$/,
    (db) => allRows(db.leads).sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0)),
  ],
  [
    /^select \* from leads where id=\?$/,
    (db, p) => {
      const row = db.leads.get(String(p[0]));
      return row ? [row] : [];
    },
  ],
  [
    /^select id,business from leads where score>=60/,
    (db) =>
      allRows(db.leads)
        .filter(
          (l) =>
            Number(l.score) >= 60 &&
            !l.do_not_contact &&
            (!l.observation || String(l.observation).length < 20),
        )
        .slice(0, 20)
        .map((l) => ({ id: l.id, business: l.business })),
  ],
  [
    /^select \* from leads where score>=60 and do_not_contact=0 and stage in \('qualified','priority','researched'\)/,
    (db, p) => {
      const firsts = firstKindLeadIds(db);
      return allRows(db.leads)
        .filter(
          (l) =>
            Number(l.score) >= 60 &&
            !l.do_not_contact &&
            ['Qualified', 'Priority', 'Researched'].includes(l.stage) &&
            !firsts.has(l.id),
        )
        .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
        .slice(0, Number(p[0]));
    },
  ],
  [
    /from leads l where l\.stage='contacted' and l\.do_not_contact=0/,
    (db) =>
      allRows(db.leads)
        .filter((l) => l.stage === 'Contacted' && !l.do_not_contact && !l.last_replied)
        .map((l) => ({
          ...l,
          first_sent: minFirstSentAt(db, l.id),
          has_fu1: outreachKindCount(db, l.id, 'fu1'),
          has_fu2: outreachKindCount(db, l.id, 'fu2'),
        })),
  ],

  // ---- leads: scalar reports ----
  [
    /^select count\(\*\) n from leads where substr\(created_at,1,10\)=\? and source_urls like/,
    (db, p) =>
      countRow(
        allRows(db.leads).filter(
          (l) => String(l.created_at).slice(0, 10) === p[0] && String(l.source_urls || '').startsWith('http'),
        ).length,
      ),
  ],
  [
    /^select count\(\*\) n from leads where substr\(created_at,1,10\)=\?$/,
    (db, p) => countRow(allRows(db.leads).filter((l) => String(l.created_at).slice(0, 10) === p[0]).length),
  ],
  [/^select count\(\*\) n from leads$/, (db) => countRow(db.leads.size)],
  [
    /from leads where score>=60 and stage not in \('archive'\)/,
    (db) => countRow(allRows(db.leads).filter((l) => Number(l.score) >= 60 && l.stage !== 'Archive').length),
  ],
  [
    /^select count\(\*\) n from leads where score>=80$/,
    (db) => countRow(allRows(db.leads).filter((l) => Number(l.score) >= 80).length),
  ],
  [
    /from leads where score between 40 and 59/,
    (db) => countRow(allRows(db.leads).filter((l) => Number(l.score) >= 40 && Number(l.score) <= 59).length),
  ],
  [
    /^select coalesce\(sum\(expected_value\),0\) n from leads/,
    (db) =>
      sumRow(
        allRows(db.leads).filter((l) => Number(l.score) >= 60 && l.stage !== 'Archive'),
        'expected_value',
      ),
  ],
  [
    /from leads where stage in \('demonstration scheduled','demo completed'\)/,
    (db) =>
      countRow(
        allRows(db.leads).filter((l) => ['Demonstration scheduled', 'Demo completed'].includes(l.stage))
          .length,
      ),
  ],
  [
    /^select count\(\*\) n from leads where stage='negotiation'$/,
    (db) => countRow(allRows(db.leads).filter((l) => l.stage === 'Negotiation').length),
  ],
  [
    /^select count\(\*\) n from leads where stage='archive'$/,
    (db) => countRow(allRows(db.leads).filter((l) => l.stage === 'Archive').length),
  ],
  [
    /^select count\(\*\) n from leads where observation_verified=0/,
    (db) => {
      const sent = sentLeadIds(db);
      return countRow(
        allRows(db.leads).filter(
          (l) =>
            !l.observation_verified && l.observation && String(l.observation).length >= 20 && !sent.has(l.id),
        ).length,
      );
    },
  ],
  [
    /from leads where score>=60 and score_detail is null/,
    (db) => countRow(allRows(db.leads).filter((l) => Number(l.score) >= 60 && l.score_detail == null).length),
  ],
  [
    /^select count\(\*\) n from leads where score>=60 and do_not_contact=0 and observation is not null/,
    (db) => {
      const firsts = firstKindLeadIds(db);
      return countRow(
        allRows(db.leads).filter(
          (l) =>
            Number(l.score) >= 60 &&
            !l.do_not_contact &&
            l.observation &&
            String(l.observation).length >= 20 &&
            !firsts.has(l.id),
        ).length,
      );
    },
  ],

  // ---- outreach ----
  [
    /^insert into outreach \(id,lead_id,kind,channel,subject,body,status,created_at\)/,
    (db, p) => {
      db.outreach.set(String(p[0]), {
        id: p[0],
        lead_id: p[1],
        kind: p[2],
        channel: p[3],
        subject: p[4],
        body: p[5],
        status: p[6],
        confirm_level: 0,
        provider_ref: null,
        error: null,
        created_at: p[7],
        approved_at: null,
        sent_at: null,
      });
      return [];
    },
  ],
  [
    /^select \* from outreach where id=\?$/,
    (db, p) => {
      const row = db.outreach.get(String(p[0]));
      return row ? [row] : [];
    },
  ],
  [
    /^update outreach set status='failed', error=\?/,
    (db, p) => {
      const row = db.outreach.get(String(p[1]));
      if (row) {
        row.status = 'failed';
        row.error = p[0];
      }
      return [];
    },
  ],
  [
    /^update outreach set status='sent', sent_at=\?/,
    (db, p) => {
      const row = db.outreach.get(String(p[3]));
      if (row) {
        row.status = 'sent';
        row.sent_at = p[0];
        row.confirm_level = p[1];
        row.provider_ref = p[2];
      }
      return [];
    },
  ],
  [
    /^update outreach set status='rejected' where id=\?$/,
    (db, p) => {
      const row = db.outreach.get(String(p[0]));
      if (row) row.status = 'rejected';
      return [];
    },
  ],
  [
    /^update outreach set status='rejected' where lead_id=\?/,
    (db, p) => {
      for (const row of allRows(db.outreach)) {
        if (row.lead_id === p[0] && ['draft', 'approved'].includes(row.status)) row.status = 'rejected';
      }
      return [];
    },
  ],
  [
    /^update outreach set body=\? where id=\?$/,
    (db, p) => {
      const row = db.outreach.get(String(p[1]));
      if (row) row.body = p[0];
      return [];
    },
  ],
  [
    /^update outreach set status='approved'/,
    (db, p) => {
      const row = db.outreach.get(String(p[1]));
      if (row && row.status === 'draft') {
        row.status = 'approved';
        row.approved_at = p[0];
        row.confirm_level = 2;
      }
      return [];
    },
  ],
  [
    /^select count\(\*\) n from outreach where substr\(created_at,1,10\)=\?$/,
    (db, p) =>
      countRow(allRows(db.outreach).filter((o) => String(o.created_at).slice(0, 10) === p[0]).length),
  ],
  [
    /^select count\(\*\) n from outreach where status='sent' and substr\(sent_at,1,10\)=\?$/,
    (db, p) =>
      countRow(
        allRows(db.outreach).filter((o) => o.status === 'sent' && String(o.sent_at).slice(0, 10) === p[0])
          .length,
      ),
  ],
  [
    /^select count\(\*\) n from outreach where status='draft'$/,
    (db) => countRow(allRows(db.outreach).filter((o) => o.status === 'draft').length),
  ],
  [
    /^select count\(\*\) n from outreach where substr\(approved_at,1,10\)=\?$/,
    (db, p) =>
      countRow(
        allRows(db.outreach).filter((o) => o.approved_at && String(o.approved_at).slice(0, 10) === p[0])
          .length,
      ),
  ],
  [
    /^select count\(\*\) n from outreach where status='sent' and substr\(sent_at,1,10\)=\? and confirm_level=3$/,
    (db, p) =>
      countRow(
        allRows(db.outreach).filter(
          (o) => o.status === 'sent' && String(o.sent_at).slice(0, 10) === p[0] && o.confirm_level === 3,
        ).length,
      ),
  ],
  [
    /^select count\(\*\) n from outreach where status='sent' and substr\(sent_at,1,10\)=\? and confirm_level=2$/,
    (db, p) =>
      countRow(
        allRows(db.outreach).filter(
          (o) => o.status === 'sent' && String(o.sent_at).slice(0, 10) === p[0] && o.confirm_level === 2,
        ).length,
      ),
  ],
  [
    /from outreach o join leads l on l\.id=o\.lead_id where o\.status='approved'/,
    (db, p) =>
      allRows(db.outreach)
        .filter((o) => o.status === 'approved' && db.leads.has(String(o.lead_id)))
        .sort((a, b) => String(a.approved_at).localeCompare(String(b.approved_at)))
        .slice(0, Number(p[0]))
        .map((o) => ({
          ...o,
          email: db.leads.get(String(o.lead_id))?.email ?? null,
          do_not_contact: db.leads.get(String(o.lead_id))?.do_not_contact ?? 0,
        })),
  ],
  [
    /from outreach o join leads l on l\.id=o\.lead_id where o\.status in \('draft','approved'\)/,
    (db) =>
      allRows(db.outreach)
        .filter((o) => ['draft', 'approved'].includes(o.status) && db.leads.has(String(o.lead_id)))
        .sort(
          (a, b) =>
            (Number(db.leads.get(String(b.lead_id))?.score) || 0) -
            (Number(db.leads.get(String(a.lead_id))?.score) || 0),
        )
        .map((o) => ({
          ...o,
          business: db.leads.get(String(o.lead_id))?.business,
          score: db.leads.get(String(o.lead_id))?.score,
          observation_verified: db.leads.get(String(o.lead_id))?.observation_verified,
        })),
  ],

  // ---- replies ----
  [
    /^insert into replies \(id,lead_id,received_at,summary,interest\)/,
    (db, p) => {
      db.replies.set(String(p[0]), {
        id: p[0],
        lead_id: p[1],
        received_at: p[2],
        summary: p[3],
        interest: p[4],
        handled: 0,
        confirm_level: 2,
      });
      return [];
    },
  ],
  [
    /^update replies set handled=1 where id=\?$/,
    (db, p) => {
      const row = db.replies.get(String(p[0]));
      if (row) row.handled = 1;
      return [];
    },
  ],
  [
    /^select count\(\*\) n from replies where substr\(received_at,1,10\)=\?$/,
    (db, p) =>
      countRow(allRows(db.replies).filter((r) => String(r.received_at).slice(0, 10) === p[0]).length),
  ],
  [
    /from replies where substr\(received_at,1,10\)=\? and handled=1/,
    (db, p) =>
      countRow(
        allRows(db.replies).filter((r) => String(r.received_at).slice(0, 10) === p[0] && r.handled === 1)
          .length,
      ),
  ],
  [
    /from replies where substr\(received_at,1,10\)=\? and interest='interested'/,
    (db, p) =>
      countRow(
        allRows(db.replies).filter(
          (r) => String(r.received_at).slice(0, 10) === p[0] && r.interest === 'interested',
        ).length,
      ),
  ],

  // ---- quotes ----
  [
    /^insert into quotes \(id,lead_id,sku,list_price/,
    (db, p) => {
      db.quotes.set(String(p[0]), {
        id: p[0],
        lead_id: p[1],
        sku: p[2],
        list_price: p[3],
        discount_pct: p[4],
        price: p[5],
        floor: p[6],
        override_ref: p[7],
        reference: p[8],
        status: 'issued',
        created_at: p[9],
        sent_at: null,
      });
      return [];
    },
  ],
  [
    /^select \* from quotes where id=\?$/,
    (db, p) => {
      const row = db.quotes.get(String(p[0]));
      return row ? [row] : [];
    },
  ],
  [
    /^select \* from quotes where reference=\? or id=\?$/,
    (db, p) => {
      const row = allRows(db.quotes).find((q) => q.reference === p[0] || q.id === p[1]);
      return row ? [row] : [];
    },
  ],
  [
    /^update quotes set status='accepted' where id=\?$/,
    (db, p) => {
      const row = db.quotes.get(String(p[0]));
      if (row) row.status = 'accepted';
      return [];
    },
  ],
  [
    /^update quotes set status='sent', sent_at=\?/,
    (db, p) => {
      const row = db.quotes.get(String(p[1]));
      if (row && row.status === 'issued') {
        row.status = 'sent';
        row.sent_at = p[0];
      }
      return [];
    },
  ],
  [
    /^select count\(\*\) n from quotes where reference like \?$/,
    (db, p) => {
      const prefix = String(p[0]).replace(/%$/, '');
      return countRow(allRows(db.quotes).filter((q) => String(q.reference || '').startsWith(prefix)).length);
    },
  ],
  [
    /^select count\(\*\) n from quotes where status in \('sent','accepted'\)/,
    (db, p) =>
      countRow(
        allRows(db.quotes).filter(
          (q) => ['sent', 'accepted'].includes(q.status) && String(q.sent_at || '').slice(0, 10) === p[0],
        ).length,
      ),
  ],
  [
    /^select coalesce\(sum\(price\),0\) n from quotes/,
    (db) => {
      const paid = new Set(allRows(db.payments).map((x) => String(x.quote_id)));
      return sumRow(
        allRows(db.quotes).filter((q) => ['issued', 'sent'].includes(q.status) && !paid.has(String(q.id))),
        'price',
      );
    },
  ],

  // ---- payments ----
  [
    /^insert into payments \(id,quote_id,reference,txid,amount_expected,created_at\)/,
    (db, p) => {
      if (p[3] && allRows(db.payments).some((x) => x.txid === p[3])) {
        throw new Error('UNIQUE constraint failed: payments.txid');
      }
      db.payments.set(String(p[0]), {
        id: p[0],
        quote_id: p[1],
        reference: p[2],
        txid: p[3],
        network: 'TRON-TRC20',
        amount_expected: p[4],
        amount_onchain: null,
        status: 'pending',
        confirm_level: 0,
        detail: null,
        created_at: p[5],
        checked_at: null,
        verified_at: null,
      });
      return [];
    },
  ],
  [
    /^select \* from payments where id=\?$/,
    (db, p) => {
      const row = db.payments.get(String(p[0]));
      return row ? [row] : [];
    },
  ],
  [
    /^select id from payments where txid=\?$/,
    (db, p) => {
      const row = allRows(db.payments).find((x) => x.txid === p[0]);
      return row ? [{ id: row.id }] : [];
    },
  ],
  [
    /^select id from payments where status='pending' and txid is not null$/,
    (db) =>
      allRows(db.payments)
        .filter((x) => x.status === 'pending' && x.txid != null)
        .map((x) => ({ id: x.id })),
  ],
  [
    /^select \* from payments order by created_at desc$/,
    (db) => allRows(db.payments).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
  ],
  [
    /^update payments set status='verified'/,
    (db, p) => {
      const row = db.payments.get(String(p[4]));
      if (row) {
        row.status = 'verified';
        row.confirm_level = 3;
        row.amount_onchain = p[0];
        row.detail = p[1];
        row.checked_at = p[2];
        row.verified_at = p[3];
      }
      return [];
    },
  ],
  [
    /^update payments set status='rejected'/,
    (db, p) => {
      const row = db.payments.get(String(p[3]));
      if (row) {
        row.status = 'rejected';
        row.amount_onchain = p[0];
        row.detail = p[1];
        row.checked_at = p[2];
      }
      return [];
    },
  ],
  [
    /^update payments set detail=\?, checked_at=\? where id=\?$/,
    (db, p) => {
      const row = db.payments.get(String(p[2]));
      if (row) {
        row.detail = p[0];
        row.checked_at = p[1];
      }
      return [];
    },
  ],
  [
    /^select count\(\*\) n from payments where status='pending'$/,
    (db) => countRow(allRows(db.payments).filter((x) => x.status === 'pending').length),
  ],
  [
    /^select coalesce\(sum\(amount_expected\),0\) n from payments/,
    (db) =>
      sumRow(
        allRows(db.payments).filter((x) => x.status === 'pending'),
        'amount_expected',
      ),
  ],
  [
    /^select count\(\*\) n from payments where status='rejected'/,
    (db, p) =>
      countRow(
        allRows(db.payments).filter(
          (x) => x.status === 'rejected' && String(x.created_at).slice(0, 10) === p[0],
        ).length,
      ),
  ],

  // ---- sales ----
  [
    /^insert or ignore into sales \(id,lead_id,quote_id,payment_id/,
    (db, p) => {
      if (!allRows(db.sales).some((s) => s.payment_id === p[3])) {
        db.sales.set(String(p[0]), {
          id: p[0],
          lead_id: p[1],
          quote_id: p[2],
          payment_id: p[3],
          sku: p[4],
          amount: p[5],
          txid: p[6],
          registered_at: p[7],
          delivery_status: 'started',
          delivered_at: null,
          owner_confirmed_delivery: 0,
        });
      }
      return [];
    },
  ],
  [
    /^update sales set delivery_status=\?/,
    (db, p) => {
      const row = db.sales.get(String(p[4]));
      if (row) {
        row.delivery_status = p[0];
        if (p[1] === 'delivered') {
          row.delivered_at = p[2];
          row.owner_confirmed_delivery = 1;
        }
      }
      return [];
    },
  ],
  [
    /^select count\(\*\) n from sales where substr\(registered_at,1,10\)=\?$/,
    (db, p) =>
      countRow(allRows(db.sales).filter((s) => String(s.registered_at).slice(0, 10) === p[0]).length),
  ],
  [
    /^select coalesce\(sum\(amount\),0\) n from sales where substr\(registered_at,1,10\)=\?$/,
    (db, p) =>
      sumRow(
        allRows(db.sales).filter((s) => String(s.registered_at).slice(0, 10) === p[0]),
        'amount',
      ),
  ],
  [
    /^select count\(\*\) n from sales where substr\(registered_at,1,7\)=\?$/,
    (db, p) => countRow(allRows(db.sales).filter((s) => String(s.registered_at).slice(0, 7) === p[0]).length),
  ],
  [
    /^select coalesce\(sum\(amount\),0\) n from sales where substr\(registered_at,1,7\)=\?$/,
    (db, p) =>
      sumRow(
        allRows(db.sales).filter((s) => String(s.registered_at).slice(0, 7) === p[0]),
        'amount',
      ),
  ],
  [
    /^select count\(\*\) n from sales where delivery_status!='delivered'$/,
    (db) => countRow(allRows(db.sales).filter((s) => s.delivery_status !== 'delivered').length),
  ],
  [
    /^select count\(\*\) n from sales where substr\(delivered_at,1,10\)=\?$/,
    (db, p) =>
      countRow(
        allRows(db.sales).filter((s) => s.delivered_at && String(s.delivered_at).slice(0, 10) === p[0])
          .length,
      ),
  ],
  [
    /^select s\.txid, s\.amount, s\.sku, s\.registered_at from sales s/,
    (db, p) =>
      allRows(db.sales)
        .filter((s) => String(s.registered_at).slice(0, 10) === p[0])
        .map((s) => ({ txid: s.txid, amount: s.amount, sku: s.sku, registered_at: s.registered_at })),
  ],
  [
    /^select sku, count\(\*\) c, sum\(amount\) a from sales/,
    (db, p) => {
      const groups = new Map<string, { sku: string; c: number; a: number }>();
      for (const s of allRows(db.sales).filter((x) => String(x.registered_at).slice(0, 10) === p[0])) {
        const g = groups.get(s.sku) ?? { sku: s.sku, c: 0, a: 0 };
        g.c += 1;
        g.a += Number(s.amount) || 0;
        groups.set(s.sku, g);
      }
      return [...groups.values()];
    },
  ],
];

// ---------------------------------------------------------------------------
// Hermetic network stub: catalog (fails -> embedded fallback), storefront site
// check, TronGrid explorer, and Resend email provider.
// ---------------------------------------------------------------------------
type Remote = {
  catalog: 'ok' | 'fail';
  site: 'ok' | 'fail' | 'throw';
  solid: 'throw' | Row | null;
  fresh: Row | null;
  events: 'throw' | { data: Row[] } | null;
  resend: 'ok' | 'reject' | 'noid' | 'badjson' | 'throw';
};
export let remote: Remote;
export const resetRemote = () => {
  remote = { catalog: 'fail', site: 'ok', solid: null, fresh: null, events: null, resend: 'ok' };
};

export const REMOTE_CATALOG = [
  {
    sku: 'PB-REMOTE-SKU',
    name: 'Remote Build',
    category: 'Remote Cat',
    tier: 'Basic',
    outcome: 'A remote outcome that converts.',
    price: 900,
    floor: 500,
    delivery: '5 Days',
    support: '10d',
    license: 'Cloud',
  },
  {
    sku: 'PB-REMOTE-FREE',
    name: 'Free Thing',
    category: 'Remote Cat',
    tier: 'Basic',
    outcome: 'Free.',
    price: null,
    floor: null,
    delivery: '0 Days',
    support: 'none',
    license: 'n/a',
  },
  {
    sku: 'PB-REMOTE-CUSTOM',
    name: 'Custom Tier',
    category: 'Remote Cat',
    tier: 'Custom',
    outcome: 'Custom outcome.',
    price: 600,
    floor: 300,
    delivery: '3 Days',
    support: '5d',
    license: 'Cloud',
  },
];

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export let fetchCalls: string[] = [];
export const fetchImpl = async (url: any): Promise<Response> => {
  const u = String(url);
  fetchCalls.push(u);
  if (u.includes('raw.githubusercontent.com')) {
    if (remote.catalog === 'ok') return jsonResponse(REMOTE_CATALOG);
    return new Response('catalog unavailable', { status: 404 });
  }
  if (u === SITE_URL) {
    if (remote.site === 'throw') throw new Error('site unreachable');
    if (remote.site === 'fail') return new Response('down', { status: 503 });
    return new Response('ok', { status: 200 });
  }
  if (u.includes('api.trongrid.io/walletsolidity/gettransactioninfobyid')) {
    if (remote.solid === 'throw') throw new Error('explorer unreachable');
    return jsonResponse(remote.solid ?? {});
  }
  if (u.includes('api.trongrid.io/wallet/gettransactioninfobyid')) {
    return jsonResponse(remote.fresh ?? {});
  }
  if (u.includes('/v1/transactions/') && u.includes('/events')) {
    if (remote.events === 'throw') throw new Error('events unreachable');
    return jsonResponse(remote.events ?? { data: [] });
  }
  if (u.includes('api.resend.com/emails')) {
    if (remote.resend === 'throw') throw new Error('resend unreachable');
    if (remote.resend === 'reject') return jsonResponse({ message: 'forbidden' }, 403);
    if (remote.resend === 'badjson') return new Response('<html>oops', { status: 200 });
    if (remote.resend === 'noid') return jsonResponse({ something: 1 }, 200);
    return jsonResponse({ id: 're_provider_123' });
  }
  throw new Error(`unexpected fetch in test: ${u}`);
};

// ---------------------------------------------------------------------------
// App bootstrap: fresh express app per scenario (mirrors server/app.ts wiring:
// express() + express.json() + initSalesAgentTables + registerSalesAgentRoutes).
// ---------------------------------------------------------------------------
export function makeEnv(db: FakeD1, overrides: Row = {}): any {
  return {
    DB: db,
    ADMIN_TOKEN,
    USDT_ADDRESS,
    SITE_URL,
    DAILY_SALES_TARGET: '3',
    DAILY_REVENUE_TARGET: '1000',
    MONTHLY_REVENUE_TARGET: '30000',
    MONTHLY_TX_TARGET: '90',
    DAILY_OUTREACH_CAP: '40',
    DAILY_NEW_LEADS_TARGET: '10',
    SENDER_CHANNEL: 'resend', // set, but no RESEND_API_KEY -> manual send path
    SENDER_FROM: 'business@playbeat.digital',
    SENDER_NAME: 'PlayBeat Digital',
    SENDER_ADDRESS: 'PlayBeat Digital, Dubai, UAE',
    OWNER_EMAIL: 'admin@playbeat.digital',
    ...overrides,
  };
}

export async function freshApp(overrides: Row = {}) {
  const db = new FakeD1();
  const env = makeEnv(db, overrides);
  const app = express();
  app.use(express.json());
  await initSalesAgentTables(env);
  await registerSalesAgentRoutes(app, env);
  app.use(((err: any, _req: any, res: any, _next: any) => {
    res.status(500).json({ error: err?.message || 'stub error' });
  }) as any);
  return { app, db, env };
}

// ---- shared helpers ----
export async function createLead(app: any, overrides: Row = {}, bodyOverrides: Row = {}): Promise<string> {
  const body = {
    business: 'Acme Corp',
    industry: 'Real Estate',
    country: 'AE',
    website: 'https://acme.example',
    channel: 'email',
    email: 'boss@acme.example',
    decision_name: 'Sara Smith',
    decision_role: 'CEO',
    primary_sku: 'PB-SVC-BW-CORP',
    observation: 'Acme just launched a 400-unit project with no online listing portal at all.',
    source_urls: 'https://acme.example/press',
    expected_value: 5000,
    ...bodyOverrides,
    ...overrides,
  };
  const res = await request(app).post('/api/sales/leads').set(auth).send(body);
  if (res.status !== 200) throw new Error(`createLead failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.ids[0] as string;
}

export const scoreBody = (need: number, authority: number, budget: number, timing: number) => ({
  need: { points: need, evidence: 'https://example.com/need' },
  authority: { points: authority, evidence: 'https://example.com/authority' },
  budget: { points: budget, evidence: 'https://example.com/budget' },
  timing: { points: timing, evidence: 'https://example.com/timing' },
});
export const QUALIFIED = scoreBody(20, 15, 10, 20); // 65 -> Qualified

export async function scoreLead(app: any, leadId: string, body: Row = QUALIFIED) {
  const res = await request(app).post(`/api/sales/leads/${leadId}/score`).set(auth).send(body);
  if (res.status !== 200) throw new Error(`scoreLead failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function issueQuote(app: any, leadId: string, body: Row) {
  return request(app)
    .post('/api/sales/quotes')
    .set(auth)
    .send({ lead_id: leadId, ...body });
}

export async function seedOutreachDraft(app: any, db: FakeD1): Promise<string> {
  const leadId = await createLead(app);
  await scoreLead(app, leadId);
  const res = await request(app).post('/api/sales/cycle/morning').set(auth);
  if (res.status !== 200) throw new Error(`seedOutreachDraft failed: ${res.status}`);
  const draft = allRows(db.outreach).find((o) => o.lead_id === leadId);
  if (!draft) throw new Error('no draft outreach created');
  return draft.id as string;
}

export const seedLeadRow = (db: FakeD1, id: string, overrides: Row = {}) => {
  db.leads.set(id, {
    id,
    business: 'Seeded Co',
    industry: null,
    country: null,
    website: null,
    channel: 'email',
    email: 'owner@seeded.example',
    decision_name: 'Seed Owner',
    decision_role: null,
    primary_sku: 'PB-SVC-BW-CORP',
    score: 70,
    score_detail: '{}',
    stage: 'Qualified',
    do_not_contact: 0,
    observation: 'A long enough verified observation about the seeded company needs.',
    observation_verified: 0,
    source_urls: 'https://seeded.example',
    expected_value: 3000,
    last_contacted: null,
    last_replied: null,
    next_follow_up: null,
    notes: null,
    created_at: nowIso(),
    ...overrides,
  });
};

export function setupSalesAgentGlobalFetch() {
  beforeAll(() => {
    vi.stubGlobal('fetch', (...args: any[]) => fetchImpl(...(args as [any])));
  });
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => {
    resetRemote();
    fetchCalls = [];
  });
}
