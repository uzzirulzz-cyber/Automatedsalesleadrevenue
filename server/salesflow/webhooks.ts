// server/salesflow/webhooks.ts — provider webhook ingestion for the quote-to-revenue
// rail: signature verification, organization attribution, replay and out-of-order
// handling, and the actual payment/refund mutation.
//
// Live provider traffic stays off unless the operator configures credentials and
// approves it; the flow is identical for sandbox and live deliveries, and both are
// recorded in the tenant-scoped provider_events ledger.

import type { RelationalDb } from '../db/relational.ts';
import { verifyPolarWebhookSignature } from '../polarWebhook.ts';
import { recordAudit } from '../tenant/audit.ts';
import { loadTenantState, saveTenantState } from '../tenant/store.ts';
import { recordPayment, recordRefund } from './payments.ts';
import { normalizeCurrency, round2 } from './state.ts';

export interface CheckoutBinding {
  provider: string;
  reference: string;
  orgId: string;
  dealId: number;
  quoteId?: number | null;
  amount: number;
  currency: string;
}

export interface WebhookOutcome {
  status: number;
  body: Record<string, unknown>;
}

export async function bindCheckout(db: RelationalDb, binding: CheckoutBinding): Promise<void> {
  await db
    .prepare(
      `INSERT INTO payment_bindings (provider, reference, org_id, deal_id, quote_id, amount, currency, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, reference) DO UPDATE SET
         org_id = excluded.org_id, deal_id = excluded.deal_id, quote_id = excluded.quote_id,
         amount = excluded.amount, currency = excluded.currency, created_at = excluded.created_at`,
    )
    .bind(
      binding.provider,
      binding.reference,
      binding.orgId,
      binding.dealId,
      binding.quoteId ?? null,
      round2(binding.amount),
      normalizeCurrency(binding.currency),
      new Date().toISOString(),
    )
    .run();
}

export async function resolveBinding(
  db: RelationalDb,
  provider: string,
  reference: string,
): Promise<CheckoutBinding | null> {
  const row = await db
    .prepare('SELECT * FROM payment_bindings WHERE provider = ? AND reference = ?')
    .bind(provider, reference)
    .first<{
      provider: string;
      reference: string;
      org_id: string;
      deal_id: number;
      quote_id: number | null;
      amount: number;
      currency: string;
    }>();
  if (!row) return null;
  return {
    provider: row.provider,
    reference: row.reference,
    orgId: row.org_id,
    dealId: Number(row.deal_id),
    quoteId: row.quote_id === null ? null : Number(row.quote_id),
    amount: Number(row.amount),
    currency: row.currency,
  };
}

export interface InboundDelivery {
  body: unknown;
  rawBody?: string | null;
  signature?: string | null;
}

const POLAR_PAID = /(^|\.)paid$|order\.completed|subscription\.active/i;
const POLAR_PENDING = /order\.created|subscription\.created/i;
const POLAR_REFUND = /refund/i;

/** Extracts the fields this workflow needs; unknown shapes are rejected, not guessed. */
function parsePolarEvent(payload: unknown): {
  eventId: string;
  type: string;
  reference: string;
  amount: number;
  currency: string;
  occurredAt: string;
} | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const event = payload as Record<string, unknown>;
  const data = (event.data || event.order || {}) as Record<string, unknown>;
  const eventId = String(event.id || event.event_id || data.id || '');
  const type = String(event.type || event.event_type || '');
  const metadata = (data.metadata || {}) as Record<string, unknown>;
  const reference = String(metadata.quote_reference || data.invoice_number || data.reference || '');
  if (!eventId || !type || !reference) return null;
  const amountMinor = Number(data.amount ?? data.total_amount ?? 0);
  return {
    eventId: eventId.slice(0, 120),
    type: type.slice(0, 60),
    reference: reference.slice(0, 120),
    // Polar amounts are integer minor units.
    amount: round2(amountMinor / 100),
    currency: normalizeCurrency(data.currency, 'USD'),
    occurredAt: String(event.timestamp || data.created_at || new Date().toISOString()),
  };
}

export async function handlePolarWebhook(
  db: RelationalDb,
  env: Record<string, string | undefined>,
  delivery: InboundDelivery,
): Promise<WebhookOutcome> {
  const signatureError = verifyPolarWebhookSignature(
    { body: delivery.body, rawBody: delivery.rawBody ?? null, signature: delivery.signature ?? null },
    env,
  );
  if (signatureError) {
    await recordAudit(db, {
      orgId: null,
      action: 'webhook.rejected',
      targetType: 'polar_webhook',
      outcome: 'denied',
      detail: { reason: signatureError.includes('not configured') ? 'secret_missing' : 'bad_signature' },
    });
    const status = signatureError.includes('not configured') ? 503 : 401;
    return { status, body: { error: signatureError } };
  }

  const parsed = parsePolarEvent(delivery.body);
  if (!parsed) {
    return { status: 400, body: { error: 'Polar payload is missing id, type or quote reference metadata.' } };
  }

  const binding = await resolveBinding(db, 'polar', parsed.reference);
  if (!binding) {
    return {
      status: 404,
      body: { error: `No checkout binding for reference "${parsed.reference}".`, counted: false },
    };
  }

  const existing = await db
    .prepare(
      'SELECT id, occurred_at, attempt FROM provider_events WHERE org_id = ? AND provider = ? AND external_id = ?',
    )
    .bind(binding.orgId, 'polar', parsed.eventId)
    .first<{ id: number; occurred_at: string; attempt: number }>();

  if (existing && parsed.occurredAt < existing.occurred_at) {
    await db
      .prepare(
        `UPDATE provider_events SET attempt = attempt + 1, status = 'out_of_order', received_at = ? WHERE id = ?`,
      )
      .bind(new Date().toISOString(), existing.id)
      .run();
    return {
      status: 200,
      body: {
        counted: false,
        outcome: 'out_of_order',
        note: 'An older provider event arrived after a newer one; the ledger was left unchanged for manual reconciliation.',
      },
    };
  }

  if (existing) {
    await db
      .prepare(
        `UPDATE provider_events SET attempt = attempt + 1, status = 'duplicate', received_at = ? WHERE id = ?`,
      )
      .bind(new Date().toISOString(), existing.id)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO provider_events
          (org_id, provider, event_type, external_id, occurred_at, received_at, attempt, status, outcome, payload_hash)
         VALUES (?, ?, ?, ?, ?, ?, 1, 'processed', 'accepted', ?)`,
      )
      .bind(
        binding.orgId,
        'polar',
        parsed.type,
        parsed.eventId,
        parsed.occurredAt,
        new Date().toISOString(),
        `sha256:${parsed.eventId}`.slice(0, 80),
      )
      .run();
  }

  const state = await loadTenantState(db, binding.orgId);
  const isRefund = POLAR_REFUND.test(parsed.type);
  const isPaid = POLAR_PAID.test(parsed.type);
  const isPending = POLAR_PENDING.test(parsed.type);

  if (isRefund) {
    const payment = state.flowPayments?.find(
      (row) =>
        row.dealId === binding.dealId && (row.status === 'confirmed' || row.status === 'partially_refunded'),
    );
    if (!payment) {
      return {
        status: 409,
        body: { counted: false, outcome: 'unmatched_refund', error: 'No confirmed payment to refund.' },
      };
    }
    const refund = recordRefund(
      state,
      {
        paymentId: payment.id,
        amount: parsed.amount,
        currency: parsed.currency,
        externalId: parsed.eventId,
        reason: parsed.type,
      },
      'polar-webhook',
    );
    if (!refund.ok) return { status: 409, body: { counted: false, error: refund.error } };
    await saveTenantState(db, binding.orgId, state);
    await recordAudit(db, {
      orgId: binding.orgId,
      action: 'webhook.refund_recorded',
      targetType: 'refund',
      targetId: refund.refund.id,
      outcome: 'success',
      detail: { currency: refund.refund.currency, amount: refund.refund.amount },
    });
    return {
      status: 200,
      body: { counted: refund.outcome === 'recorded', outcome: refund.outcome, refundId: refund.refund.id },
    };
  }

  if (!isPaid && !isPending) {
    return {
      status: 200,
      body: {
        counted: false,
        outcome: 'ignored',
        note: `Event type "${parsed.type}" does not affect revenue.`,
      },
    };
  }

  const payment = recordPayment(
    state,
    {
      dealId: binding.dealId,
      quoteId: binding.quoteId ?? undefined,
      amount: parsed.amount || binding.amount,
      currency: parsed.currency || binding.currency,
      provider: 'polar',
      status: isPaid ? 'confirmed' : 'pending',
      externalId: parsed.eventId,
      receivedAt: parsed.occurredAt,
    },
    'polar-webhook',
  );
  if (!payment.ok) return { status: 409, body: { counted: false, error: payment.error } };
  await saveTenantState(db, binding.orgId, state);
  await recordAudit(db, {
    orgId: binding.orgId,
    action: payment.outcome === 'recorded' ? 'webhook.payment_recorded' : 'webhook.payment_replayed',
    targetType: 'payment',
    targetId: payment.payment.id,
    outcome: 'success',
    detail: { currency: payment.payment.currency, amount: payment.payment.amount },
  });
  return {
    status: 200,
    body: {
      recorded: payment.outcome === 'recorded',
      counted: payment.outcome === 'recorded' && isPaid,
      outcome: payment.outcome,
      status: payment.payment.status,
      paymentId: payment.payment.id,
    },
  };
}
