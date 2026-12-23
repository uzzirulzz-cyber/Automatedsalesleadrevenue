// tests/salesagent.test.ts — integration tests for server/salesagent.ts against an in-memory fake D1.
// WRITE-TESTS-ONLY artifact: no source files are modified. The fake D1 below is a
// translation-table stub keyed on the exact SQL strings the module emits — not a SQL engine.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { initSalesAgentTables, registerSalesAgentRoutes } from '../server/salesagent.ts';

type Row = Record<string, any>;

const ADMIN_TOKEN = 'test-admin-token';
const auth = { Authorization: `Bearer ${ADMIN_TOKEN}` };
const USDT_ADDRESS = 'TGTiqyvzVeJ2epbcugsY5o2YdbAX6k4M59'; // value from wrangler.toml
const USDT_TRC20_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const SITE_URL = 'https://playbeat.digital';

const nowIso = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Fake D1: prepare/bind/first/all/run/exec backed by Maps, plus a handler per
// exact SQL statement used by server/salesagent.ts.
// ---------------------------------------------------------------------------
class FakeD1 {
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

const allRows = (m: Map<string, Row> | Map<number, Row>) => [...m.values()];
const countRow = (n: number): Row[] => [{ n }];
const sumRow = (rows: Row[], col: string): Row[] => [
  { n: rows.reduce((a, r) => a + (Number(r[col]) || 0), 0) },
];
const sentLeadIds = (db: FakeD1) =>
  new Set(
    allRows(db.outreach)
      .filter((o) => o.status === 'sent')
      .map((o) => o.lead_id),
  );
const firstKindLeadIds = (db: FakeD1) =>
  new Set(
    allRows(db.outreach)
      .filter((o) => o.kind === 'first')
      .map((o) => o.lead_id),
  );
const minFirstSentAt = (db: FakeD1, leadId: string) => {
  const times = allRows(db.outreach)
    .filter((o) => o.lead_id === leadId && o.kind === 'first' && o.status === 'sent')
    .map((o) => String(o.sent_at))
    .sort();
  return times[0] ?? null;
};
const outreachKindCount = (db: FakeD1, leadId: string, kind: string) =>
  allRows(db.outreach).filter((o) => o.lead_id === leadId && o.kind === kind).length;

type Handler = (db: FakeD1, p: any[]) => Row[];
const HANDLERS: Array<[RegExp, Handler]> = [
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
let remote: Remote;
const resetRemote = () => {
  remote = { catalog: 'fail', site: 'ok', solid: null, fresh: null, events: null, resend: 'ok' };
};

const REMOTE_CATALOG = [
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

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchCalls: string[] = [];
const fetchImpl = async (url: any): Promise<Response> => {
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
function makeEnv(db: FakeD1, overrides: Row = {}): any {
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

async function freshApp(overrides: Row = {}) {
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
async function createLead(app: any, overrides: Row = {}, bodyOverrides: Row = {}): Promise<string> {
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
  expect(res.status).toBe(200);
  return res.body.ids[0] as string;
}

const scoreBody = (need: number, authority: number, budget: number, timing: number) => ({
  need: { points: need, evidence: 'https://example.com/need' },
  authority: { points: authority, evidence: 'https://example.com/authority' },
  budget: { points: budget, evidence: 'https://example.com/budget' },
  timing: { points: timing, evidence: 'https://example.com/timing' },
});
const QUALIFIED = scoreBody(20, 15, 10, 20); // 65 -> Qualified

async function scoreLead(app: any, leadId: string, body: Row = QUALIFIED) {
  const res = await request(app).post(`/api/sales/leads/${leadId}/score`).set(auth).send(body);
  expect(res.status).toBe(200);
  return res.body;
}

async function issueQuote(app: any, leadId: string, body: Row) {
  return request(app)
    .post('/api/sales/quotes')
    .set(auth)
    .send({ lead_id: leadId, ...body });
}

async function seedOutreachDraft(app: any, db: FakeD1): Promise<string> {
  const leadId = await createLead(app);
  await scoreLead(app, leadId);
  const res = await request(app).post('/api/sales/cycle/morning').set(auth);
  expect(res.status).toBe(200);
  const draft = allRows(db.outreach).find((o) => o.lead_id === leadId);
  expect(draft).toBeTruthy();
  return draft!.id as string;
}

const seedLeadRow = (db: FakeD1, id: string, overrides: Row = {}) => {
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

// ---------------------------------------------------------------------------

describe('sales agent routes (fake D1)', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', (...args: any[]) => fetchImpl(...(args as [any])));
  });
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => {
    resetRemote();
    fetchCalls = [];
  });

  // ---- health + auth -------------------------------------------------------
  it('health endpoint is public', async () => {
    const { app } = await freshApp();
    const res = await request(app).get('/api/sales/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(typeof res.body.ts).toBe('string');
    // first app bootstrap fetches the (stubbed, failing) remote catalog -> embedded fallback
    expect(fetchCalls.some((u) => u.includes('raw.githubusercontent.com'))).toBe(true);
  });

  it('rejects every protected route without a valid admin bearer token', async () => {
    const { app } = await freshApp();
    const protectedRoutes: Array<[string, string]> = [
      ['get', '/api/sales/leads'],
      ['post', '/api/sales/leads'],
      ['post', '/api/sales/leads/lead-1/score'],
      ['post', '/api/sales/leads/lead-1/verify-observation'],
      ['post', '/api/sales/leads/lead-1/opt-out'],
      ['get', '/api/sales/queue'],
      ['post', '/api/sales/outreach/out-1/approve'],
      ['post', '/api/sales/outreach/out-1/reject'],
      ['post', '/api/sales/outreach/out-1/mark-sent'],
      ['post', '/api/sales/replies'],
      ['post', '/api/sales/replies/rpl-1/handled'],
      ['post', '/api/sales/quotes'],
      ['post', '/api/sales/quotes/q-1/sent'],
      ['post', '/api/sales/payments'],
      ['get', '/api/sales/payments'],
      ['post', '/api/sales/sales/sale-1/delivery'],
      ['post', '/api/sales/cycle/morning'],
      ['post', '/api/sales/cycle/evening'],
      ['get', '/api/sales/report'],
      ['get', '/api/sales/catalog'],
    ];
    for (const [method, path] of protectedRoutes) {
      const res = await (request(app) as any)[method](path);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'unauthorized' });
    }
  });

  it('rejects a wrong bearer token and a wrong-length token', async () => {
    const { app } = await freshApp();
    const sameLength = await request(app)
      .get('/api/sales/leads')
      .set('Authorization', `Bearer ${'x'.repeat(ADMIN_TOKEN.length)}`);
    const tooShort = await request(app).get('/api/sales/leads').set('Authorization', 'Bearer nope');
    const noBearer = await request(app).get('/api/sales/leads').set('Authorization', ADMIN_TOKEN);
    expect(sameLength.status).toBe(401);
    expect(tooShort.status).toBe(401);
    expect(noBearer.status).toBe(401);
  });

  // ---- leads ---------------------------------------------------------------
  it('upserts leads (single + array), skips business-less rows, rejects unknown skus', async () => {
    const { app, db } = await freshApp();
    const one = await request(app).post('/api/sales/leads').set(auth).send({
      business: 'Solo Co',
      primary_sku: 'PB-SVC-BW-CORP',
      id: 'PB-L-fixed',
      observation: 'Solo Co observation long enough for drafting later on.',
    });
    expect(one.status).toBe(200);
    expect(one.body.ids).toEqual(['PB-L-fixed']);
    const row = db.leads.get('PB-L-fixed')!;
    expect(row).toMatchObject({
      business: 'Solo Co',
      stage: 'Researched',
      do_not_contact: 0,
      primary_sku: 'PB-SVC-BW-CORP',
    });

    // re-upsert preserves created_at (COALESCE subquery)
    const firstCreated = row.created_at;
    await request(app).post('/api/sales/leads').set(auth).send({ id: 'PB-L-fixed', business: 'Solo Co v2' });
    expect(db.leads.get('PB-L-fixed')!.created_at).toBe(firstCreated);
    expect(db.leads.get('PB-L-fixed')!.business).toBe('Solo Co v2');

    const many = await request(app)
      .post('/api/sales/leads')
      .set(auth)
      .send([
        { business: 'Array One' },
        { business: 'Array Two' },
        { not_business: true }, // skipped: no business
      ]);
    expect(many.status).toBe(200);
    expect(many.body.ids).toHaveLength(2);

    const badSku = await request(app)
      .post('/api/sales/leads')
      .set(auth)
      .send({ business: 'Bad Sku Co', primary_sku: 'NOPE' });
    expect(badSku.status).toBe(400);
    expect(badSku.body.error).toBe('unknown sku NOPE');

    expect(allRows(db.events).some((e) => e.type === 'leads_upserted' && e.confirm_level === 1)).toBe(true);
  });

  it('lists leads ordered by score descending', async () => {
    const { app } = await freshApp();
    const low = await createLead(
      app,
      {},
      { business: 'Low Co', observation: 'Low Co has a modest but real need documented here.' },
    );
    const high = await createLead(
      app,
      {},
      { business: 'High Co', observation: 'High Co has an urgent, well-documented need right now.' },
    );
    await scoreLead(app, high, scoreBody(30, 25, 25, 20)); // 100 -> Priority
    await scoreLead(app, low, scoreBody(10, 5, 5, 5)); // 25 -> Archive
    const res = await request(app).get('/api/sales/leads').set(auth);
    expect(res.status).toBe(200);
    expect(res.body[0].business).toBe('High Co');
    expect(res.body.map((l: Row) => l.business)).toContain('Low Co');
  });

  it('scores a lead with full evidence into Priority and stores score details', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const res = await request(app)
      .post(`/api/sales/leads/${leadId}/score`)
      .set(auth)
      .send(scoreBody(30, 25, 25, 20));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 100, stage: 'Priority', warnings: [] });
    expect(res.body.detail.need).toEqual({ points: 30, evidence: 'https://example.com/need' });
    const row = db.leads.get(leadId)!;
    expect(row.score).toBe(100);
    expect(row.stage).toBe('Priority');
    expect(JSON.parse(row.score_detail).budget.points).toBe(25);
    expect(allRows(db.events).some((e) => e.type === 'lead_scored' && e.ref === leadId)).toBe(true);
  });

  it('returns 404 when scoring an unknown lead', async () => {
    const { app } = await freshApp();
    const res = await request(app).post('/api/sales/leads/does-not-exist/score').set(auth).send(QUALIFIED);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not found' });
  });

  it('drops unevidenced points, caps authority without a named decision-maker, and buckets stages', async () => {
    const { app, db } = await freshApp();
    const noName = await createLead(
      app,
      {},
      {
        business: 'No Name Co',
        decision_name: undefined,
        observation: 'No Name Co needs a site rebuilt and documented properly.',
      },
    );
    const res = await request(app)
      .post(`/api/sales/leads/${noName}/score`)
      .set(auth)
      .send(scoreBody(30, 25, 25, 20));
    // authority 25 capped at 15 (no decision_name); evidence present so other points stand
    expect(res.body.total).toBe(90);
    expect(res.body.stage).toBe('Priority');
    expect(res.body.warnings.join(' ')).toMatch(/capped at 15/);

    // points without evidence URLs are dropped to zero with a warning
    const noEv = await createLead(
      app,
      {},
      { business: 'NoEv Co', observation: 'NoEv Co needs a documented site need recorded today.' },
    );
    const noEvRes = await request(app)
      .post(`/api/sales/leads/${noEv}/score`)
      .set(auth)
      .send({
        need: { points: 30 },
        authority: { points: 25 },
        budget: { points: 25, evidence: 'not-a-url' },
        timing: { points: 20, evidence: 'https://example.com/timing' },
      });
    expect(noEvRes.body.total).toBe(20); // only the evidenced timing points survive
    expect(noEvRes.body.stage).toBe('Archive');
    expect(noEvRes.body.warnings.join(' ')).toMatch(/no evidence URL/);
    expect(noEvRes.body.detail.need.points).toBe(0);

    const mid = await createLead(
      app,
      {},
      { business: 'Mid Co', observation: 'Mid Co needs a modest site with documented demand.' },
    );
    const midRes = await request(app)
      .post(`/api/sales/leads/${mid}/score`)
      .set(auth)
      .send(scoreBody(20, 10, 10, 10));
    expect(midRes.body.total).toBe(50);
    expect(midRes.body.stage).toBe('Nurture');

    const cold = await createLead(
      app,
      {},
      { business: 'Cold Co', observation: 'Cold Co has a small need documented today.' },
    );
    const coldRes = await request(app)
      .post(`/api/sales/leads/${cold}/score`)
      .set(auth)
      .send(scoreBody(5, 5, 5, 5));
    expect(coldRes.body.total).toBe(20);
    expect(coldRes.body.stage).toBe('Archive');
    expect(db.leads.get(cold)!.stage).toBe('Archive');

    // clamping: negative to 0, over-max to max
    const clamp = await createLead(
      app,
      {},
      { business: 'Clamp Co', observation: 'Clamp Co has an edge-case scoring need documented.' },
    );
    const clampRes = await request(app)
      .post(`/api/sales/leads/${clamp}/score`)
      .set(auth)
      .send(scoreBody(-5, 999, 0, 0));
    expect(clampRes.body.total).toBe(25); // need 0, authority capped to 25 (has decision_name), budget 0, timing 0
    expect(clampRes.body.detail.need.points).toBe(0);
    expect(clampRes.body.detail.authority.points).toBe(25);
  });

  it('verifies an observation at owner level', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const res = await request(app).post(`/api/sales/leads/${leadId}/verify-observation`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(db.leads.get(leadId)!.observation_verified).toBe(1);
    expect(allRows(db.events).some((e) => e.type === 'observation_verified' && e.confirm_level === 2)).toBe(
      true,
    );
  });

  it('opts a lead out: archives it and rejects its pending outreach', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    db.outreach.set('OUT-1', {
      id: 'OUT-1',
      lead_id: leadId,
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'draft',
      confirm_level: 0,
      provider_ref: null,
      error: null,
      created_at: nowIso(),
      approved_at: null,
      sent_at: null,
    });
    const res = await request(app).post(`/api/sales/leads/${leadId}/opt-out`).set(auth);
    expect(res.status).toBe(200);
    expect(db.leads.get(leadId)).toMatchObject({ do_not_contact: 1, stage: 'Archive' });
    expect(db.outreach.get('OUT-1')!.status).toBe('rejected');
    expect(allRows(db.events).some((e) => e.type === 'opt_out')).toBe(true);
  });

  // ---- queue + outreach lifecycle -----------------------------------------
  it('queue view joins outreach drafts with lead business/score', async () => {
    const { app } = await freshApp();
    const leadId = await createLead(app);
    await scoreLead(app, leadId);
    await request(app).post('/api/sales/cycle/morning').set(auth);
    const res = await request(app).get('/api/sales/queue').set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      lead_id: leadId,
      status: 'draft',
      business: 'Acme Corp',
      score: 65,
      observation_verified: 0,
    });
  });

  it('morning cycle drafts first-touch outreach from the qualified queue', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    await scoreLead(app, leadId);
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.site).toBe(200);
    expect(res.body.queue).toMatchObject({ drafted: 1, skipped: [] });
    const draft = allRows(db.outreach).find((o) => o.lead_id === leadId)!;
    expect(draft).toMatchObject({ kind: 'first', channel: 'email', status: 'draft' });
    expect(draft.subject).toContain('Acme Corp');
    expect(draft.body).toContain('Hello Sara,');
    expect(draft.body).toContain('reply STOP');
    expect(
      allRows(db.events).some(
        (e) => e.type === 'site_check' && e.detail === 'HTTP 200' && e.confirm_level === 3,
      ),
    ).toBe(true);
    expect(allRows(db.events).some((e) => e.type === 'queue_built')).toBe(true);
  });

  it('morning cycle skips qualified leads with bad sku or too-short observations', async () => {
    const { app, db } = await freshApp({ SENDER_NAME: 'Custom Sender', SENDER_ADDRESS: undefined });
    // lead whose primary_sku is not in the catalog (impossible via API; seeded directly)
    seedLeadRow(db, 'PB-L-badsku', { business: 'BadSku Co', primary_sku: 'PB-DOES-NOT-EXIST' });
    // qualified lead with a too-short observation
    seedLeadRow(db, 'PB-L-shortobs', { business: 'ShortObs Co', observation: 'too short' });
    // lead without a decision_name drafts as "there" + custom sender block
    seedLeadRow(db, 'PB-L-noname', { business: 'NoName Co', decision_name: null });
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.queue.drafted).toBe(1);
    expect(res.body.queue.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ lead: 'PB-L-badsku', reason: expect.stringContaining('not in catalog') }),
        expect.objectContaining({
          lead: 'PB-L-shortobs',
          reason: 'lead has no verified specific observation (playbook rule 1)',
        }),
      ]),
    );
    const draft = allRows(db.outreach).find((o) => o.lead_id === 'PB-L-noname')!;
    expect(draft.body).toContain('Hello there,');
    expect(draft.body).toContain('Custom Sender, PlayBeat Digital');
    expect(draft.body).toContain("If this isn't relevant, reply STOP");
  });

  it('morning cycle respects the daily outreach cap minus drafts already created today', async () => {
    const { app, db } = await freshApp({ DAILY_OUTREACH_CAP: '2', DAILY_OUTREACH_CAP_BOGUS: undefined });
    seedLeadRow(db, 'PB-L-a');
    seedLeadRow(db, 'PB-L-b');
    seedLeadRow(db, 'PB-L-c');
    // one draft already exists today -> cap 2 - 1 = room for a single new draft
    db.outreach.set('OUT-seed', {
      id: 'OUT-seed',
      lead_id: 'PB-L-a',
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'draft',
      confirm_level: 0,
      provider_ref: null,
      error: null,
      created_at: nowIso(),
      approved_at: null,
      sent_at: null,
    });
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.queue.drafted).toBe(1);
  });

  it('morning cycle drafts follow-up 1 for leads first-contacted 5 days ago', async () => {
    const { app, db } = await freshApp();
    const fiveDaysAgo = new Date(Date.now() - 5 * 86400000).toISOString();
    seedLeadRow(db, 'PB-L-fu', { stage: 'Contacted' });
    db.outreach.set('OUT-first', {
      id: 'OUT-first',
      lead_id: 'PB-L-fu',
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'sent',
      confirm_level: 3,
      provider_ref: 'ref',
      error: null,
      created_at: fiveDaysAgo,
      approved_at: fiveDaysAgo,
      sent_at: fiveDaysAgo,
    });
    // a due follow-up whose lead has a catalog-less sku is silently skipped (draft build error)
    seedLeadRow(db, 'PB-L-fu-bad', { stage: 'Contacted', primary_sku: 'PB-NOT-A-SKU' });
    db.outreach.set('OUT-first-bad', {
      id: 'OUT-first-bad',
      lead_id: 'PB-L-fu-bad',
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'sent',
      confirm_level: 3,
      provider_ref: 'ref',
      error: null,
      created_at: fiveDaysAgo,
      approved_at: fiveDaysAgo,
      sent_at: fiveDaysAgo,
    });
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    const fu1 = allRows(db.outreach).find((o) => o.kind === 'fu1')!;
    expect(fu1).toBeTruthy();
    expect(fu1.status).toBe('draft');
    expect(fu1.subject).toContain('Re: Seeded Co');
    // a Contacted lead with no first-touch send is ignored
    seedLeadRow(db, 'PB-L-nofirst', { stage: 'Contacted' });
    const again = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(again.body.queue.drafted).toBe(0);
  });

  it('morning cycle drafts follow-up 2 only after fu1 exists and 10 days elapsed', async () => {
    const { app, db } = await freshApp();
    const twelveDaysAgo = new Date(Date.now() - 12 * 86400000).toISOString();
    seedLeadRow(db, 'PB-L-fu2', { stage: 'Contacted' });
    db.outreach.set('OUT-first2', {
      id: 'OUT-first2',
      lead_id: 'PB-L-fu2',
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'sent',
      confirm_level: 3,
      provider_ref: 'ref',
      error: null,
      created_at: twelveDaysAgo,
      approved_at: twelveDaysAgo,
      sent_at: twelveDaysAgo,
    });
    db.outreach.set('OUT-fu1', {
      id: 'OUT-fu1',
      lead_id: 'PB-L-fu2',
      kind: 'fu1',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'sent',
      confirm_level: 3,
      provider_ref: 'ref',
      error: null,
      created_at: twelveDaysAgo,
      approved_at: twelveDaysAgo,
      sent_at: twelveDaysAgo,
    });
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    const fu2 = allRows(db.outreach).find((o) => o.kind === 'fu2')!;
    expect(fu2).toBeTruthy();
    expect(fu2.status).toBe('draft');
    expect(allRows(db.outreach).filter((o) => o.kind === 'fu2')).toHaveLength(1);
  });

  it('sendApproved with no configured sender channel defers approved drafts to the owner', async () => {
    // main env: SENDER_CHANNEL === 'resend' but RESEND_API_KEY missing
    const { app, db } = await freshApp();
    const draftId = await seedOutreachDraft(app, db);
    await request(app).post(`/api/sales/outreach/${draftId}/approve`).set(auth).send({});
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.send).toMatchObject({ sent: 0, failed: 0, manual_pending: 1 });
    expect(res.body.send.reason).toContain('no sender channel configured');
    expect(db.outreach.get(draftId)!.status).toBe('approved');

    // and with no channel at all
    const { app: app2, db: db2 } = await freshApp({ SENDER_CHANNEL: undefined });
    const draftId2 = await seedOutreachDraft(app2, db2);
    await request(app2).post(`/api/sales/outreach/${draftId2}/approve`).set(auth).send({});
    const res2 = await request(app2).post('/api/sales/cycle/morning').set(auth);
    expect(res2.body.send.manual_pending).toBe(1);
  });

  it('sendApproved sends via Resend and records provider-verified status; flags do-not-contact and email-less leads', async () => {
    const { app, db } = await freshApp({ RESEND_API_KEY: 're_test_key' });
    const good = await createLead(
      app,
      {},
      {
        business: 'Good Co',
        observation: 'Good Co has a documented need for a full corporate website rebuild.',
      },
    );
    const dnc = await createLead(
      app,
      {},
      { business: 'Dnc Co', observation: 'Dnc Co has a documented need for a corporate website rebuild.' },
    );
    const noEmail = await createLead(
      app,
      {},
      {
        business: 'NoEmail Co',
        email: undefined,
        observation: 'NoEmail Co has a documented need for a corporate website rebuild.',
      },
    );
    await scoreLead(app, good);
    await scoreLead(app, dnc);
    await scoreLead(app, noEmail);
    await request(app).post('/api/sales/cycle/morning').set(auth); // drafts 3
    const drafts = allRows(db.outreach);
    expect(drafts).toHaveLength(3);
    for (const d of drafts) await request(app).post(`/api/sales/outreach/${d.id}/approve`).set(auth).send({});
    db.leads.get(dnc)!.do_not_contact = 1; // owner opts out after approval

    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.send).toMatchObject({ sent: 1, failed: 2, manual_pending: 0 });
    const sentRow = db.outreach.get(drafts.find((d) => d.lead_id === good)!.id)!;
    expect(sentRow).toMatchObject({ status: 'sent', confirm_level: 3, provider_ref: 're_provider_123' });
    expect(sentRow.sent_at).toBeTruthy();
    expect(db.leads.get(good)!.stage).toBe('Contacted');
    expect(db.outreach.get(drafts.find((d) => d.lead_id === dnc)!.id)).toMatchObject({
      status: 'failed',
      error: 'do_not_contact',
    });
    expect(db.outreach.get(drafts.find((d) => d.lead_id === noEmail)!.id)).toMatchObject({
      status: 'failed',
      error: 'no email on lead',
    });
    expect(allRows(db.events).some((e) => e.type === 'outreach_sent' && e.confirm_level === 3)).toBe(true);
  });

  it('sendApproved records provider failures (reject, no-id payload, bad json, network throw)', async () => {
    for (const mode of ['reject', 'noid', 'badjson', 'throw'] as const) {
      const { app, db } = await freshApp({ RESEND_API_KEY: 're_test_key' });
      const draftId = await seedOutreachDraft(app, db);
      await request(app).post(`/api/sales/outreach/${draftId}/approve`).set(auth).send({});
      remote.resend = mode;
      const res = await request(app).post('/api/sales/cycle/morning').set(auth);
      expect(res.status).toBe(200);
      expect(res.body.send).toMatchObject({ sent: 0, failed: 1, manual_pending: 0 });
      const row = db.outreach.get(draftId)!;
      expect(row.status).toBe('failed');
      expect(String(row.error)).toMatch(/provider 403|provider 200|resend unreachable/);
      expect(db.leads.get(row.lead_id)!.stage).toBe('Qualified'); // lead untouched on failure
    }
  });

  it('approves drafts (with optional body edit), rejects 404s, and is idempotent on already-approved', async () => {
    const { app, db } = await freshApp();
    const missing = await request(app).post('/api/sales/outreach/nope/approve').set(auth).send({});
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'not found' });

    const draftId = await seedOutreachDraft(app, db);
    const res = await request(app)
      .post(`/api/sales/outreach/${draftId}/approve`)
      .set(auth)
      .send({ body: 'Edited copy' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(db.outreach.get(draftId)).toMatchObject({
      status: 'approved',
      confirm_level: 2,
      body: 'Edited copy',
    });
    expect(db.outreach.get(draftId)!.approved_at).toBeTruthy();
    // second approve is a no-op on status but still ok
    const again = await request(app).post(`/api/sales/outreach/${draftId}/approve`).set(auth).send({});
    expect(again.status).toBe(200);

    const reject = await request(app).post(`/api/sales/outreach/${draftId}/reject`).set(auth).send({});
    expect(reject.status).toBe(200);
    expect(db.outreach.get(draftId)!.status).toBe('rejected');
  });

  it('mark-sent: 404 unknown, 400 when not approved, and marks approved first-touch as owner-confirmed sent', async () => {
    const { app, db } = await freshApp();
    const missing = await request(app).post('/api/sales/outreach/nope/mark-sent').set(auth).send({});
    expect(missing.status).toBe(404);

    const draftId = await seedOutreachDraft(app, db);
    const tooEarly = await request(app).post(`/api/sales/outreach/${draftId}/mark-sent`).set(auth).send({});
    expect(tooEarly.status).toBe(400);
    expect(tooEarly.body).toEqual({ error: 'only approved drafts can be marked sent' });

    await request(app).post(`/api/sales/outreach/${draftId}/approve`).set(auth).send({});
    const res = await request(app).post(`/api/sales/outreach/${draftId}/mark-sent`).set(auth).send({});
    expect(res.status).toBe(200);
    const leadId = db.outreach.get(draftId)!.lead_id;
    expect(db.outreach.get(draftId)).toMatchObject({ status: 'sent', confirm_level: 2, provider_ref: null });
    expect(db.leads.get(leadId)).toMatchObject({ stage: 'Contacted' });
    expect(db.leads.get(leadId)!.last_contacted).toBeTruthy();
  });

  it('mark-sent on a follow-up only records last_contacted without changing lead stage', async () => {
    const { app, db } = await freshApp();
    seedLeadRow(db, 'PB-L-fu', { stage: 'Qualified' });
    db.outreach.set('OUT-fu1', {
      id: 'OUT-fu1',
      lead_id: 'PB-L-fu',
      kind: 'fu1',
      channel: 'email',
      subject: 'Re:',
      body: 'b',
      status: 'approved',
      confirm_level: 2,
      provider_ref: null,
      error: null,
      created_at: nowIso(),
      approved_at: nowIso(),
      sent_at: null,
    });
    const res = await request(app).post('/api/sales/outreach/OUT-fu1/mark-sent').set(auth).send({});
    expect(res.status).toBe(200);
    expect(db.leads.get('PB-L-fu')!.stage).toBe('Qualified');
    expect(db.leads.get('PB-L-fu')!.last_contacted).toBeTruthy();
  });

  // ---- replies -------------------------------------------------------------
  it('logs replies: interested moves the lead, opt-out archives it, missing lead_id is 400', async () => {
    const { app, db } = await freshApp();
    const bad = await request(app).post('/api/sales/replies').set(auth).send({ summary: 'no lead' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'lead_id required' });

    const leadId = await createLead(app);
    const ok = await request(app)
      .post('/api/sales/replies')
      .set(auth)
      .send({ lead_id: leadId, summary: 'send details', interest: 'interested' });
    expect(ok.status).toBe(200);
    expect(db.leads.get(leadId)).toMatchObject({ stage: 'Interested' });
    expect(db.leads.get(leadId)!.last_replied).toBeTruthy();
    const reply = allRows(db.replies).find((r) => r.lead_id === leadId)!;
    expect(reply).toMatchObject({ summary: 'send details', interest: 'interested', handled: 0 });

    // opt-out interest: archives lead + rejects pending outreach
    db.outreach.set('OUT-2', {
      id: 'OUT-2',
      lead_id: leadId,
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'draft',
      confirm_level: 0,
      provider_ref: null,
      error: null,
      created_at: nowIso(),
      approved_at: null,
      sent_at: null,
    });
    const out = await request(app)
      .post('/api/sales/replies')
      .set(auth)
      .send({ lead_id: leadId, interest: 'opt_out' });
    expect(out.status).toBe(200);
    expect(db.leads.get(leadId)).toMatchObject({ do_not_contact: 1, stage: 'Archive' });
    expect(db.outreach.get('OUT-2')!.status).toBe('rejected');

    const handled = await request(app).post(`/api/sales/replies/${reply.id}/handled`).set(auth).send({});
    expect(handled.status).toBe(200);
    expect(db.replies.get(reply.id)!.handled).toBe(1);
  });

  // ---- quotes: validation, floors, discount limits --------------------------
  it('rejects quotes for unknown lead, do-not-contact lead, unknown sku, and negative discount', async () => {
    const { app, db } = await freshApp();
    const noLead = await issueQuote(app, 'missing', { sku: 'PB-SVC-BW-CORP' });
    expect(noLead.status).toBe(422);
    expect(noLead.body.error).toBe('lead not found');

    const leadId = await createLead(app);
    await request(app).post(`/api/sales/leads/${leadId}/opt-out`).set(auth).send({});
    const dnc = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    expect(dnc.status).toBe(422);
    expect(dnc.body.error).toBe('lead is do_not_contact');

    const fresh = await createLead(
      app,
      {},
      { business: 'Quote Co', observation: 'Quote Co needs a corporate website with documented demand.' },
    );
    const sku = await issueQuote(app, fresh, { sku: 'NOT-A-SKU' });
    expect(sku.status).toBe(422);
    expect(sku.body.error).toBe('unknown sku');

    const neg = await issueQuote(app, fresh, { sku: 'PB-SVC-BW-CORP', discount_pct: -5 });
    expect(neg.status).toBe(422);
    expect(neg.body.error).toBe('negative discount');
    expect(db.quotes.size).toBe(0);
  });

  it('issues a quote at list price with a sequential reference and TRC-20 payment block', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const res = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    expect(res.status).toBe(200);
    const day = today().replace(/-/g, '');
    expect(res.body).toMatchObject({
      reference: `PB-${day}-001`,
      sku: 'PB-SVC-BW-CORP',
      price_usd: 1400,
      breaches: [],
    });
    expect(res.body.payment).toEqual({
      network: 'TRON (TRC-20) ONLY',
      token: 'USDT',
      address: USDT_ADDRESS,
      send_exactly: '1400.00',
      reference: `PB-${day}-001`,
    });
    expect(res.body.note).toContain('mark sent via POST /api/quotes/:id/sent');
    const row = [...db.quotes.values()][0];
    expect(row).toMatchObject({
      list_price: 1400,
      discount_pct: 0,
      price: 1400,
      floor: 850,
      status: 'issued',
      override_ref: null,
    });
    expect(allRows(db.events).some((e) => e.type === 'quote_issued')).toBe(true);

    // second quote today gets sequence 002
    const second = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    expect(second.body.reference).toBe(`PB-${day}-002`);
  });

  it('allows discounts within the tier limit and prices them correctly', async () => {
    const { app } = await freshApp();
    const leadId = await createLead(app);
    const basic = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP', discount_pct: 10 }); // Basic limit 10
    expect(basic.status).toBe(200);
    expect(basic.body.price_usd).toBe(1260);
    expect(basic.body.breaches).toEqual([]);

    // a benign override reference on an in-limit quote is recorded but adds no breaches
    const withOverride = await issueQuote(app, leadId, {
      sku: 'PB-SVC-BW-CORP',
      discount_pct: 5,
      override_ref: 'OWNER-NOTE',
    });
    expect(withOverride.status).toBe(200);
    expect(withOverride.body.breaches).toEqual([]);

    const pro = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CMS', discount_pct: 12 }); // Professional limit 12
    expect(pro.status).toBe(200);
    expect(pro.body.price_usd).toBe(2464);

    const ent = await issueQuote(app, leadId, { sku: 'PB-SVC-RE-PORTAL', discount_pct: 15 }); // Enterprise limit 15
    expect(ent.status).toBe(200);
    expect(ent.body.price_usd).toBe(4420);
  });

  it('blocks discounts above the tier limit without an owner override reference', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const over = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP', discount_pct: 20 });
    expect(over.status).toBe(422);
    expect(over.body.error).toBe(
      'blocked by pricing rules — owner approval reference required (override_ref)',
    );
    expect(over.body.breaches).toEqual(['discount 20% exceeds Basic limit 10%']);
    expect(db.quotes.size).toBe(0);

    const proOver = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CMS', discount_pct: 13 });
    expect(proOver.status).toBe(422);
    expect(proOver.body.breaches).toEqual(['discount 13% exceeds Professional limit 12%']);
  });

  it('blocks prices below the floor and reports both breaches when limits are also exceeded', async () => {
    const { app } = await freshApp();
    const leadId = await createLead(app);
    const belowFloor = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP', discount_pct: 45 }); // 770 < floor 850
    expect(belowFloor.status).toBe(422);
    expect(belowFloor.body.breaches).toEqual([
      'discount 45% exceeds Basic limit 10%',
      'price $770 below floor $850',
    ]);
  });

  it('issues rule-breaching quotes when an owner override reference is supplied', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const res = await issueQuote(app, leadId, {
      sku: 'PB-SVC-BW-CORP',
      discount_pct: 45,
      override_ref: 'OWNER-2025-001',
    });
    expect(res.status).toBe(200);
    expect(res.body.price_usd).toBe(770);
    expect(res.body.breaches).toHaveLength(2);
    const row = [...db.quotes.values()][0];
    expect(row.override_ref).toBe('OWNER-2025-001');
    expect(row.price).toBe(770);
  });

  it('marks a quote sent and moves its lead to Payment pending', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    const res = await request(app).post(`/api/sales/quotes/${quote.body.quote_id}/sent`).set(auth).send({});
    expect(res.status).toBe(200);
    expect(db.quotes.get(quote.body.quote_id)).toMatchObject({ status: 'sent' });
    expect(db.quotes.get(quote.body.quote_id)!.sent_at).toBeTruthy();
    expect(db.leads.get(leadId)!.stage).toBe('Payment pending');
  });

  // ---- payments -------------------------------------------------------------
  it('rejects payment claims with unknown quote, malformed txid, and duplicate txid', async () => {
    const { app, db } = await freshApp();
    const noQuote = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: 'NOPE', txid: 'a'.repeat(64) });
    expect(noQuote.status).toBe(404);
    expect(noQuote.body).toEqual({ error: 'quote/reference not found' });

    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    const badTx = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: 'not-a-hash' });
    expect(badTx.status).toBe(400);
    expect(badTx.body.error).toBe('txid must be a 64-hex TRON hash — screenshots are never proof');

    const txid = 'ab'.repeat(32);
    remote.solid = {}; // tx not found -> pending
    const first = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid });
    expect(first.status).toBe(200);
    const dup = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('this txid is already registered against a payment');
    expect(db.payments.size).toBe(1);
  });

  it('verifies a valid USDT payment end to end: payment verified, quote accepted, sale recorded, lead in delivery', async () => {
    const { app, db } = await freshApp({ TRONGRID_API_KEY: 'tron-key' });
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    const txid = 'cd'.repeat(32);
    remote.solid = { id: txid, receipt: { result: 'SUCCESS' } };
    remote.events = {
      data: [
        {
          event_name: 'Transfer',
          contract_address: USDT_TRC20_CONTRACT,
          result: { to: USDT_ADDRESS, value: '1400000000' },
        },
      ],
    };
    const res = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'verified', amount_onchain: 1400, amount_expected: 1400 });
    expect(res.body.detail).toContain('official USDT-TRC20 transfer');
    expect(res.body.verified_at).toBeTruthy();

    const pay = [...db.payments.values()][0];
    expect(pay).toMatchObject({ status: 'verified', confirm_level: 3 });
    expect(db.quotes.get(quote.body.quote_id)!.status).toBe('accepted');
    expect(db.leads.get(leadId)!.stage).toBe('Delivery in progress');
    const sale = [...db.sales.values()][0];
    expect(sale).toMatchObject({
      lead_id: leadId,
      quote_id: quote.body.quote_id,
      sku: 'PB-SVC-BW-CORP',
      amount: 1400,
      txid,
      delivery_status: 'started',
    });
    expect(allRows(db.events).some((e) => e.type === 'sale_confirmed' && e.confirm_level === 3)).toBe(true);
    expect(allRows(db.events).some((e) => e.type === 'payment_claimed' && e.confirm_level === 0)).toBe(true);

    // with a confirmed sale on the books, the report lists the tx hash and sold sku
    const report = await request(app).get('/api/sales/report').set(auth);
    expect(report.status).toBe(200);
    expect(report.text).toContain(txid);
    expect(report.text).toContain('PB-SVC-BW-CORP ×1 ($1400)');
    expect(report.text).toContain('Confirmed sales | **1**');
  });

  it('keeps payments pending when the tx is not found or not yet solidified', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = {};
    remote.fresh = {};
    const missing = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: 'ef'.repeat(32) });
    expect(missing.status).toBe(200);
    expect(missing.body).toMatchObject({ status: 'pending' });
    expect(missing.body.detail).toBe('tx not found yet');
    expect(missing.body.checked_at).toBeTruthy();

    remote.solid = {};
    remote.fresh = { id: 'ff'.repeat(32) };
    const unsolid = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ quote_id: quote.body.quote_id, txid: 'ff'.repeat(32) });
    expect(unsolid.status).toBe(200);
    expect(unsolid.body).toMatchObject({ status: 'pending' });
    expect(unsolid.body.detail).toBe('tx seen on chain, not yet solidified (waiting for finality)');
    expect(db.sales.size).toBe(0);
  });

  it('rejects payments with wrong amount, wrong recipient, no USDT transfer event, or failed receipt', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });

    const caseTx = async (txid: string, solid: Row, events: any) => {
      remote.solid = { id: txid, ...solid };
      remote.events = events;
      const res = await request(app)
        .post('/api/sales/payments')
        .set(auth)
        .send({ reference: quote.body.reference, txid });
      expect(res.status).toBe(200);
      return res.body;
    };

    const wrongAmount = await caseTx(
      '01'.repeat(32),
      { receipt: { result: 'SUCCESS' } },
      {
        data: [
          {
            event_name: 'Transfer',
            contract_address: USDT_TRC20_CONTRACT,
            result: { to: USDT_ADDRESS, value: '999' },
          },
        ],
      },
    );
    expect(wrongAmount).toMatchObject({ status: 'rejected' });
    expect(wrongAmount.detail).toBe('amount 0.000999 ≠ invoiced 1400.00');
    expect(wrongAmount.amount_onchain).toBe(0.000999);

    const wrongRecipient = await caseTx(
      '02'.repeat(32),
      { receipt: { result: 'SUCCESS' } },
      {
        data: [
          {
            event_name: 'Transfer',
            contract_address: USDT_TRC20_CONTRACT,
            result: { to: 'T' + 'a'.repeat(33), value: '1400000000' },
          },
        ],
      },
    );
    expect(wrongRecipient).toMatchObject({ status: 'rejected' });
    expect(wrongRecipient.detail).toContain('is not the PlayBeat wallet');

    const noUsdt = await caseTx(
      '03'.repeat(32),
      { receipt: { result: 'SUCCESS' } },
      {
        data: [
          {
            event_name: 'Transfer',
            contract_address: 'TSOMEOTHERCONTRACT0000000000000000000',
            result: { to: USDT_ADDRESS, value: '1400000000' },
          },
        ],
      },
    );
    expect(noUsdt.detail).toContain('no USDT (official contract) Transfer event');

    const failedReceipt = await caseTx(
      '04'.repeat(32),
      { receipt: { result: 'OUT_OF_ENERGY' } },
      { data: [] },
    );
    expect(failedReceipt).toMatchObject({ status: 'rejected' });
    expect(failedReceipt.detail).toBe('execution status OUT_OF_ENERGY');
    expect(allRows(db.events).some((e) => e.type === 'payment_rejected' && e.confirm_level === 3)).toBe(true);
    expect(allRows(db.sales)).toHaveLength(0);
  });

  it('records explorer-unreachable payments as pending with an error detail', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = 'throw';
    const res = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: '05'.repeat(32) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'pending' });
    expect(res.body.detail).toContain('explorer unreachable');
    expect([...db.payments.values()][0].status).toBe('pending');
  });

  it('accepts hex-form (0x-prefixed and uppercase) TRON recipient addresses by re-encoding them', async () => {
    const { app } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    // base58-decode the configured wallet to its 21-byte hex form (41 + addr + checksum)
    const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let n = 0n;
    for (const ch of USDT_ADDRESS) n = n * 58n + BigInt(B58.indexOf(ch));
    const hex = n.toString(16).padStart(50, '0');
    const addrHex = hex.slice(2, 42); // 40-char address hex without the 0x41 prefix

    remote.solid = { id: '06'.repeat(32), receipt: { result: 'SUCCESS' } };
    remote.events = {
      data: [
        {
          event_name: 'Transfer',
          contract_address: USDT_TRC20_CONTRACT,
          result: { to: `0x${addrHex}`, value: '1400000000' },
        },
      ],
    };
    const first = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: '06'.repeat(32) });
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('verified');

    remote.solid = { id: '07'.repeat(32), receipt: { result: 'SUCCESS' } };
    remote.events = {
      data: [
        {
          event_name: 'Transfer',
          contract_address: USDT_TRC20_CONTRACT,
          result: { to: hex.slice(0, 42).toUpperCase(), value: '1400000000' },
        },
      ],
    };
    const second = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ quote_id: quote.body.quote_id, txid: '07'.repeat(32) });
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('verified');

    // indexed event-result keys ({'1': to, '2': value}) and a receipt-less solidity payload also verify
    remote.solid = { id: '08'.repeat(32) }; // no receipt field at all
    remote.events = {
      data: [
        {
          event_name: 'Transfer',
          contract_address: USDT_TRC20_CONTRACT,
          result: { '1': USDT_ADDRESS, '2': '1400000000' },
        },
      ],
    };
    const third = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ quote_id: quote.body.quote_id, txid: '08'.repeat(32) });
    expect(third.status).toBe(200);
    expect(third.body.status).toBe('verified');
  });

  it('accepts uppercase txids (normalized to lowercase) and lists payments newest first', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = {};
    remote.fresh = {};
    const txid = 'AB'.repeat(32);
    const res = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid });
    expect(res.status).toBe(200);
    expect([...db.payments.values()][0].txid).toBe(txid.toLowerCase());

    const list = await request(app).get('/api/sales/payments').set(auth);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ reference: quote.body.reference, status: 'pending' });
  });

  // ---- delivery ---------------------------------------------------------------
  it('updates delivery status, clamps invalid statuses, and marks delivered sales + leads', async () => {
    const { app, db } = await freshApp();
    seedLeadRow(db, 'PB-L-del');
    db.sales.set('SALE-1', {
      id: 'SALE-1',
      lead_id: 'PB-L-del',
      quote_id: 'Q-1',
      payment_id: 'PAY-1',
      sku: 'PB-SVC-BW-CORP',
      amount: 1400,
      txid: 'aa'.repeat(32),
      registered_at: nowIso(),
      delivery_status: 'started',
      delivered_at: null,
      owner_confirmed_delivery: 0,
    });

    const inProgress = await request(app)
      .post('/api/sales/sales/SALE-1/delivery')
      .set(auth)
      .send({ status: 'in_progress' });
    expect(inProgress.status).toBe(200);
    expect(db.sales.get('SALE-1')).toMatchObject({
      delivery_status: 'in_progress',
      delivered_at: null,
      owner_confirmed_delivery: 0,
    });

    const bogus = await request(app)
      .post('/api/sales/sales/SALE-1/delivery')
      .set(auth)
      .send({ status: 'teleported' });
    expect(bogus.status).toBe(200);
    expect(db.sales.get('SALE-1')!.delivery_status).toBe('in_progress'); // clamped

    const delivered = await request(app)
      .post('/api/sales/sales/SALE-1/delivery')
      .set(auth)
      .send({ status: 'delivered' });
    expect(delivered.status).toBe(200);
    expect(db.sales.get('SALE-1')).toMatchObject({
      delivery_status: 'delivered',
      owner_confirmed_delivery: 1,
    });
    expect(db.sales.get('SALE-1')!.delivered_at).toBeTruthy();
    expect(db.leads.get('PB-L-del')!.stage).toBe('Delivered');
  });

  // ---- cycles ---------------------------------------------------------------
  it('morning cycle records a failing or unreachable storefront check', async () => {
    const { app: appA, db: dbA } = await freshApp();
    remote.site = 'fail';
    const fail = await request(appA).post('/api/sales/cycle/morning').set(auth);
    expect(fail.status).toBe(200);
    expect(fail.body.site).toBe(503);
    expect(
      allRows(dbA.events).some(
        (e) => e.type === 'site_check' && e.detail === 'HTTP 503' && e.confirm_level === 1,
      ),
    ).toBe(true);

    const { app: appB, db: dbB } = await freshApp();
    remote.site = 'throw';
    const down = await request(appB).post('/api/sales/cycle/morning').set(auth);
    expect(down.status).toBe(200);
    expect(down.body.site).toBe(0);
    expect(
      allRows(dbB.events).some((e) => e.type === 'site_check' && String(e.detail).startsWith('FAILED')),
    ).toBe(true);
  });

  it('evening cycle re-checks pending payments, persists the report, and skips email without a sender key', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = {};
    remote.fresh = {};
    await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: 'bb'.repeat(32) });

    const res = await request(app).post('/api/sales/cycle/evening').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.day).toBe(today());
    expect(res.body.tasks).toHaveLength(9);
    expect(res.body.targets).toHaveLength(4);
    expect(res.body.targets.find((t: Row) => t.name === 'Confirmed sales today')).toMatchObject({
      actual: 0,
      target: 3,
    });
    const report = db.reports.get(today())!;
    expect(report).toBeTruthy();
    expect(report.markdown).toContain('DAILY SALES REPORT');
    expect(JSON.parse(report.json).day).toBe(today());
    expect(allRows(db.events).some((e) => e.type === 'cycle_evening')).toBe(true);
    expect(fetchCalls.some((u) => u.includes('api.resend.com'))).toBe(false); // no key -> no report email
  });

  it('evening cycle emails the owner report when a resend sender is fully configured', async () => {
    const { app, db } = await freshApp({ RESEND_API_KEY: 're_test_key' });
    const res = await request(app).post('/api/sales/cycle/evening').set(auth);
    expect(res.status).toBe(200);
    expect(db.reports.get(today())).toBeTruthy();
    expect(fetchCalls.some((u) => u.includes('api.resend.com/emails'))).toBe(true);
  });

  // ---- reports ---------------------------------------------------------------
  it('daily report markdown reflects stubbed CRM state (0 sales, 1 pending claim)', async () => {
    const { app, db } = await freshApp({ SENDER_CHANNEL: undefined });
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = {};
    remote.fresh = {};
    await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: 'cc'.repeat(32) });

    // a qualified lead with a short observation, an unevidenced qualified score, and a rejected payment
    const shortObs = await createLead(app, {}, { business: 'ShortObs Report Co', observation: 'too short' });
    await scoreLead(app, shortObs);
    seedLeadRow(db, 'PB-L-unevidenced', { score_detail: null });
    const rejectedQuote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP', discount_pct: 0 });
    remote.solid = { id: 'dd'.repeat(32), receipt: { result: 'OUT_OF_ENERGY' } };
    remote.events = { data: [] };
    await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: rejectedQuote.body.reference, txid: 'dd'.repeat(32) });

    const res = await request(app).get('/api/sales/report').set(auth);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.text).toContain('# PLAYBEAT DIGITAL — DAILY SALES REPORT');
    expect(res.text).toContain('Confirmed sales | **0**');
    expect(res.text).toContain('1 awaiting finality ($1400.00)');
    // quote has a payment row attached -> not invoiced-open
    expect(res.text).toContain('invoiced-open $0.00');
    expect(res.text).toContain('storefront HTTP 200 not recorded today');
    // problems board: missing observations, unevidenced scores, manual sending, rejected payment
    expect(res.text).toContain('lack a verified observation');
    expect(res.text).toContain('qualified score(s) have no evidence breakdown');
    expect(res.text).toContain('no automated sender channel');
    expect(res.text).toContain('1 payment(s) rejected (wrong amount/token/recipient)');
    expect(res.text).toContain('1 payment(s) rejected today');
  });

  it('report json honors the date query parameter and falls back to default targets on malformed env vars', async () => {
    const { app } = await freshApp({
      DAILY_SALES_TARGET: 'bogus',
      DAILY_REVENUE_TARGET: '',
      MONTHLY_REVENUE_TARGET: 'x',
      MONTHLY_TX_TARGET: 'also-bogus',
      DAILY_OUTREACH_CAP: 'nope',
    });
    const res = await request(app)
      .get('/api/sales/report')
      .set(auth)
      .query({ format: 'json', date: '2020-01-01' });
    expect(res.status).toBe(200);
    expect(res.body.day).toBe('2020-01-01');
    expect(res.body.tasks).toHaveLength(9);
    expect(res.body.targets.find((t: Row) => t.name === 'Verified revenue today')).toMatchObject({
      actual: 0,
      target: 1000,
    });
    // malformed numeric env vars fall back to the coded defaults (3 / 1000 / 30000 / 90)
    const names = res.body.targets.map((t: Row) => [t.name, t.target]);
    expect(names).toEqual([
      ['Confirmed sales today', 3],
      ['Verified revenue today', 1000],
      ['Month-to-date revenue', 30000],
      ['Month-to-date transactions', 90],
    ]);
    const todayRes = await request(app).get('/api/sales/report').set(auth).query({ format: 'json' });
    expect(todayRes.body.day).toBe(today());
    // empty CRM: 0 sales, 0 pending claims, all problems surfaced
    const problems = todayRes.body.tasks.find((t: Row) => t.key === 'report');
    expect(problems).toMatchObject({ actual: 1, target: 1 });
  });

  it('morning-verified site check is reflected in the report task board', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/sales/cycle/morning').set(auth);
    const res = await request(app).get('/api/sales/report').set(auth).query({ format: 'json' });
    const catalogTask = res.body.tasks.find((t: Row) => t.key === 'catalog_live');
    expect(catalogTask).toMatchObject({ actual: 1, level: 3 });
  });

  // ---- catalog ---------------------------------------------------------------
  it('serves the embedded fallback catalog when the remote catalog fetch fails', async () => {
    const { app } = await freshApp();
    const res = await request(app).get('/api/sales/catalog').set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(4);
    expect(res.body[0]).toMatchObject({ sku: 'PB-SVC-BW-CORP', tier: 'Basic', price: 1400, floor: 850 });
    // the catalog fetch happened on first app bootstrap (module caches it for the process lifetime)
    expect(fetchCalls.some((u) => u.includes('raw.githubusercontent.com'))).toBe(false);
  });

  it('loads a remote catalog when the fetch succeeds and rejects null-priced skus at quote time', async () => {
    remote.catalog = 'ok';
    vi.resetModules();
    const mod = await import('../server/salesagent.ts');
    const db = new FakeD1();
    const env = makeEnv(db);
    const app = express();
    app.use(express.json());
    await mod.initSalesAgentTables(env);
    await mod.registerSalesAgentRoutes(app, env);

    const catalog = await request(app).get('/api/sales/catalog').set(auth);
    expect(catalog.status).toBe(200);
    expect(catalog.body[0]).toMatchObject({ sku: 'PB-REMOTE-SKU', price: 900, floor: 500 });

    const lead = await request(app)
      .post('/api/sales/leads')
      .set(auth)
      .send({ business: 'Remote Co', primary_sku: 'PB-REMOTE-SKU' });
    expect(lead.status).toBe(200);
    const ok = await issueQuote(app, lead.body.ids[0], { sku: 'PB-REMOTE-SKU', discount_pct: 10 });
    expect(ok.status).toBe(200);
    expect(ok.body.price_usd).toBe(810);
    const nullPrice = await issueQuote(app, lead.body.ids[0], { sku: 'PB-REMOTE-FREE' });
    expect(nullPrice.status).toBe(422);
    expect(nullPrice.body.error).toBe('unknown sku');

    // a tier absent from DISCOUNT_LIMIT gets limit 0: any discount breaches without an override
    const customTier = await issueQuote(app, lead.body.ids[0], { sku: 'PB-REMOTE-CUSTOM', discount_pct: 1 });
    expect(customTier.status).toBe(422);
    expect(customTier.body.breaches).toEqual(['discount 1% exceeds Custom limit 0%']);
  });
});
