import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { stripe } from '@/lib/stripe';
import { post } from './ledger';

export class PayoutError extends Error {}

/** The seller ships: the payout waits for delivery, or goes out PAYOUT_RELEASE_DAYS later if the buyer never confirms. */
export async function markShipped(sellerId: string, sellerOrderId: string, tracking: string): Promise<void> {
  if (!/^[A-Z0-9-]{6,40}$/i.test(tracking)) throw new PayoutError('Enter the carrier tracking number.');
  const days = env().PAYOUT_RELEASE_DAYS;
  const rows = await db()`update seller_orders set status = 'shipped', tracking_number = ${tracking}, shipped_at = now(),
      release_after = now() + make_interval(secs => ${days * 86400})
    where id = ${sellerOrderId} and seller_id = ${sellerId} and status = 'paid' returning id`;
  if (!rows.length) throw new PayoutError('Only a paid order that has not shipped yet can be marked shipped.');
}

/** The buyer confirms delivery: the payout is due now. */
export async function confirmDelivery(buyerId: string, sellerOrderId: string): Promise<void> {
  const rows = await db()`update seller_orders so set status = 'delivered', delivered_at = now(), release_after = now()
    from orders o where so.id = ${sellerOrderId} and o.id = so.order_id and o.buyer_id = ${buyerId} and so.status = 'shipped' returning so.id`;
  if (!rows.length) throw new PayoutError('Only a shipped order can be confirmed as delivered.');
  await releasePayout(sellerOrderId);
}

export type PayoutResult = 'paid' | 'not_due' | 'held' | 'seller_not_ready' | 'nothing_left' | 'done_already';

/**
 * Sends the seller's share for one seller order as a Stripe transfer from the original charge (source_transaction),
 * once. The row lock serializes this with refunds and disputes on the same seller order; the idempotency key makes a
 * retried call (worker crash, network error) land on the same transfer.
 */
export async function releasePayout(sellerOrderId: string): Promise<PayoutResult> {
  return db().begin(async (tx) => {
    const [so] = await tx<{ id: string; order_id: string; status: string; payout_cents: number; refunded_seller_cents: number; transfer_id: string | null;
      hold_reason: string | null; release_after: Date | null; payout_attempt: number; charge_id: string; stripe_account_id: string | null; seller_status: string }[]>`
      select so.id, so.order_id, so.status, so.payout_cents, so.refunded_seller_cents, so.transfer_id, so.hold_reason, so.release_after, so.payout_attempt,
             o.charge_id, s.stripe_account_id, s.status as seller_status
      from seller_orders so join orders o on o.id = so.order_id join sellers s on s.id = so.seller_id
      where so.id = ${sellerOrderId} for update of so`;
    if (!so) throw new PayoutError(`seller order ${sellerOrderId} not found`);
    if (so.transfer_id || so.status === 'paid_out') return 'done_already';
    if (so.hold_reason) return 'held';
    if (!['shipped', 'delivered'].includes(so.status) || !so.release_after || so.release_after > new Date()) return 'not_due';
    if (so.seller_status !== 'active' || !so.stripe_account_id) return 'seller_not_ready';

    const amount = so.payout_cents - so.refunded_seller_cents;
    if (amount <= 0) {
      await tx`update seller_orders set status = 'refunded' where id = ${so.id}`;
      return 'nothing_left';
    }
    const transfer = await stripe().transfers.create({
      amount, currency: 'gbp', destination: so.stripe_account_id, source_transaction: so.charge_id, transfer_group: `order_${so.order_id}`,
      metadata: { seller_order_id: so.id },
    }, { idempotencyKey: `transfer-${so.id}-${so.payout_attempt}` });

    await tx`update seller_orders set status = 'paid_out', transfer_id = ${transfer.id} where id = ${so.id}`;
    await post(tx, `transfer:${so.id}:${so.payout_attempt}`, so.order_id, [
      { account: 'seller_payable', amount: -amount, seller_order_id: so.id },
      { account: 'seller_transfers', amount, seller_order_id: so.id },
    ], `Transfer ${transfer.id}`);
    return 'paid';
  });
}

/** Payouts whose release time has passed (buyer never confirmed). Run by the worker every few seconds. */
export async function releaseDue(limit = 50): Promise<number> {
  const due = await db()<{ id: string }[]>`select id from seller_orders
    where status in ('shipped', 'delivered') and transfer_id is null and hold_reason is null and release_after <= now()
    order by release_after limit ${limit}`;
  let paid = 0;
  for (const { id } of due) if ((await releasePayout(id)) === 'paid') paid++;
  return paid;
}
