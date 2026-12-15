import type Stripe from 'stripe';
import { db } from '@/lib/db';
import { onCheckoutCompleted, onCheckoutExpired } from './payments';
import { onDisputeClosed, onDisputeCreated } from './disputes';
import { onRefundUpdated } from './refunds';
import { syncSellerAccount } from './sellers';

/**
 * Inbox: the webhook stores each Stripe event once (primary key = event id) and queues it in the same statement.
 * A duplicate delivery inserts nothing and queues nothing. The worker does the work, with retries and a dead letter queue.
 */
export async function receive(event: { id: string; type: string; account?: string | null }, payload: unknown): Promise<boolean> {
  const rows = await db()`with ins as (
      insert into stripe_events (id, type, account, payload) values (${event.id}, ${event.type}, ${event.account ?? null}, ${db().json(payload as never)})
      on conflict (id) do nothing returning id)
    select pgmq.send('stripe_events', jsonb_build_object('id', id)) from ins`;
  return rows.length > 0;
}

type Thin = { id: string; type: string; related_object?: { id: string; type: string } };

/** Runs one stored event. Every handler is safe to run again: the worker may retry after a crash. */
export async function handle(id: string): Promise<'done' | 'ignored'> {
  const [row] = await db()<{ type: string; payload: unknown; processed_at: Date | null }[]>`select type, payload, processed_at from stripe_events where id = ${id}`;
  if (!row) throw new Error(`event ${id} not stored`);
  if (row.processed_at) return 'done';

  let handled = true;
  if (row.type.startsWith('v2.core.account')) {
    const thin = row.payload as Thin;
    if (thin.related_object?.type === 'v2.core.account') await syncSellerAccount(thin.related_object.id);
  } else {
    const object = (row.payload as Stripe.Event).data.object;
    switch (row.type) {
      case 'checkout.session.completed': await onCheckoutCompleted(object as Stripe.Checkout.Session); break;
      case 'checkout.session.expired': await onCheckoutExpired(object as Stripe.Checkout.Session); break;
      case 'refund.created': case 'refund.updated': await onRefundUpdated(object as Stripe.Refund); break;
      case 'charge.dispute.created': await onDisputeCreated(object as Stripe.Dispute); break;
      case 'charge.dispute.closed': await onDisputeClosed(object as Stripe.Dispute); break;
      default: handled = false;   // charge.succeeded, transfer.created, funds_withdrawn...: stored for audit, nothing to do
    }
  }
  await db()`update stripe_events set processed_at = now(), last_error = null where id = ${id}`;
  return handled ? 'done' : 'ignored';
}
