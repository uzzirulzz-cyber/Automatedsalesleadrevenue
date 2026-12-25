// tests/salesagent/shared/handlersPayments.ts — HANDLERS chunk: quote, payment,
// and sale statements (extracted verbatim from tests/salesagent/shared.ts).
// NOTE: element order matters; handlers.ts concatenates chunks in the original order.
import type { Handler } from './d1.ts';
import { allRows, countRow, sumRow } from './d1.ts';

export const paymentHandlers: Array<[RegExp, Handler]> = [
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
    /^select count\(\*\) n from quotes where status in \('issued','sent'\)/,
    (db) => countRow(allRows(db.quotes).filter((q) => ['issued', 'sent'].includes(q.status)).length),
  ],
  [
    /^select coalesce\(sum\(q\.price\),0\) n from quotes q/,
    (db) => {
      const paid = new Set(
        allRows(db.payments)
          .filter((x) => ['pending', 'verified'].includes(x.status))
          .map((x) => String(x.quote_id)),
      );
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
