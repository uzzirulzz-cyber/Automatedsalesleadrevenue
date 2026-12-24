// tests/salesagent/shared/handlersOutreach.ts — HANDLERS chunk: outreach and reply
// statements (extracted verbatim from tests/salesagent/shared.ts).
// NOTE: element order matters; handlers.ts concatenates chunks in the original order.
import type { Handler } from './d1.ts';
import { allRows, countRow } from './d1.ts';

export const outreachHandlers: Array<[RegExp, Handler]> = [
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
];
