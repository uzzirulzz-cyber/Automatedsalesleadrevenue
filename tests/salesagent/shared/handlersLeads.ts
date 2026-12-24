// tests/salesagent/shared/handlersLeads.ts — HANDLERS chunk: schema init, events,
// reports, and lead statements (extracted verbatim from tests/salesagent/shared.ts).
// NOTE: element order matters; handlers.ts concatenates chunks in the original order.
import type { Handler } from './d1.ts';
import {
  allRows,
  countRow,
  firstKindLeadIds,
  minFirstSentAt,
  outreachKindCount,
  sentLeadIds,
  sumRow,
} from './d1.ts';

export const leadHandlers: Array<[RegExp, Handler]> = [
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
];
