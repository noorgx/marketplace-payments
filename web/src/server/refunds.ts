import { refundSplit } from '@/domain/refund';
import { db } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { post } from './ledger';

export class RefundError extends Error {}

/**
 * Refunds part or all of one seller order, in three steps so no Stripe call can happen twice:
 *  1. claim: lock the seller order, split the amount, write the refund row and reserve the running totals (commit);
 *  2. Stripe: reverse the seller's share if they were already paid (a refund never touches a transfer under separate
 *     charges and transfers), then refund the buyer; both keyed by the refund row id;
 *  3. finish: record ids, statuses and the ledger posting. If step 2 fails for good, the reservation is given back.
 * A crash between steps leaves a pending row; resumePendingRefunds() runs steps 2 and 3 again with the same keys.
 */
export async function refundSellerOrder(sellerOrderId: string, amount: number, reason: string, actor: { sellerId?: string; admin?: boolean }): Promise<string> {
  const refundId = await claim(sellerOrderId, amount, reason, actor);
  await settle(refundId);
  return refundId;
}

async function claim(sellerOrderId: string, amount: number, reason: string, actor: { sellerId?: string; admin?: boolean }): Promise<string> {
  return db().begin(async (tx) => {
    const [so] = await tx<{ id: string; seller_id: string; status: string; subtotal_cents: number; shipping_cents: number; tax_cents: number; fee_cents: number;
      payout_cents: number; refunded_cents: number; refunded_tax_cents: number; refunded_fee_cents: number; refunded_seller_cents: number;
      transfer_id: string | null; hold_reason: string | null }[]>`select * from seller_orders where id = ${sellerOrderId} for update`;
    if (!so) throw new RefundError('Order not found.');
    if (!actor.admin && actor.sellerId !== so.seller_id) throw new RefundError('Only the seller or an admin can refund this order.');
    if (!['paid', 'shipped', 'delivered', 'paid_out'].includes(so.status)) throw new RefundError(`An order that is ${so.status.replace('_', ' ')} cannot be refunded.`);
    if (so.hold_reason) throw new RefundError('This order is under dispute; the card network decides the outcome.');

    let split;
    try {
      split = refundSplit({ subtotal: so.subtotal_cents, shipping: so.shipping_cents, tax: so.tax_cents, fee: so.fee_cents, payout: so.payout_cents,
        refunded: so.refunded_cents, refundedTax: so.refunded_tax_cents, refundedFee: so.refunded_fee_cents, refundedSeller: so.refunded_seller_cents }, amount);
    } catch (e) {
      throw new RefundError((e as Error).message);
    }
    const [row] = await tx<{ id: string }[]>`insert into refunds (seller_order_id, amount_cents, reason, tax_cents, fee_cents, seller_cents, reverse_transfer_id)
      values (${so.id}, ${amount}, ${reason}, ${split.tax}, ${split.fee}, ${split.seller}, ${so.transfer_id}) returning id`;
    await tx`update seller_orders set refunded_cents = refunded_cents + ${amount}, refunded_tax_cents = refunded_tax_cents + ${split.tax},
      refunded_fee_cents = refunded_fee_cents + ${split.fee}, refunded_seller_cents = refunded_seller_cents + ${split.seller} where id = ${so.id}`;
    return row.id;
  });
}

type RefundRow = { id: string; seller_order_id: string; amount_cents: number; tax_cents: number; fee_cents: number; seller_cents: number;
  reverse_transfer_id: string | null; reversal_id: string | null; stripe_refund_id: string | null; status: string; order_id: string; charge_id: string };

async function settle(refundId: string): Promise<void> {
  const [r] = await db()<RefundRow[]>`select r.*, so.order_id, o.charge_id from refunds r join seller_orders so on so.id = r.seller_order_id
    join orders o on o.id = so.order_id where r.id = ${refundId}`;
  if (!r || r.status !== 'pending') return;

  let reversalId = r.reversal_id;
  let refund;
  try {
    if (r.reverse_transfer_id && r.seller_cents > 0 && !reversalId) {
      const rev = await stripe().transfers.createReversal(r.reverse_transfer_id, { amount: r.seller_cents, metadata: { refund_id: r.id } }, { idempotencyKey: `reversal-${r.id}` });
      reversalId = rev.id;
      await db()`update refunds set reversal_id = ${rev.id}, updated_at = now() where id = ${r.id}`;
    }
    refund = await stripe().refunds.create({ charge: r.charge_id, amount: r.amount_cents, reason: 'requested_by_customer', metadata: { refund_id: r.id, seller_order_id: r.seller_order_id } },
      { idempotencyKey: `refund-${r.id}` });
  } catch (e) {
    const err = e as { code?: string; type?: string; message: string };
    const final = err.type === 'StripeInvalidRequestError' || err.code === 'balance_insufficient';
    if (!final) throw e;   // network or Stripe outage: stays pending, resumed later with the same keys
    if (reversalId) throw new RefundError(`The seller's share was taken back (${reversalId}) but the refund failed: ${err.message}. Retry from the admin page.`);
    await giveBack(r, err.message);
    throw new RefundError(err.code === 'balance_insufficient'
      ? 'The seller has already withdrawn this money. Ask them to top up, or refund from the platform as a goodwill payment.'
      : `Stripe refused the refund: ${err.message}`);
  }

  await db().begin(async (tx) => {
    const [so] = await tx<{ refunded_cents: number; total: number }[]>`select refunded_cents, subtotal_cents + shipping_cents + tax_cents as total
      from seller_orders where id = ${r.seller_order_id} for update`;
    await tx`update refunds set stripe_refund_id = ${refund.id}, status = ${refund.status === 'succeeded' ? 'succeeded' : 'pending'}, updated_at = now() where id = ${r.id}`;
    if (so.refunded_cents === so.total) await tx`update seller_orders set status = 'refunded' where id = ${r.seller_order_id}`;
    const [{ left }] = await tx<{ left: number }[]>`select sum(subtotal_cents + shipping_cents + tax_cents - refunded_cents)::int as left from seller_orders where order_id = ${r.order_id}`;
    await tx`update orders set status = ${left === 0 ? 'refunded' : 'partially_refunded'} where id = ${r.order_id}`;
    await post(tx, `refund:${r.id}`, r.order_id, [
      { account: 'refunds', amount: r.amount_cents, seller_order_id: r.seller_order_id },
      { account: 'tax_payable', amount: -r.tax_cents, seller_order_id: r.seller_order_id },
      { account: 'platform_fees', amount: -r.fee_cents, seller_order_id: r.seller_order_id },
      { account: reversalId ? 'seller_transfers' : 'seller_payable', amount: -r.seller_cents, seller_order_id: r.seller_order_id },
    ], `Refund ${refund.id}${reversalId ? `, reversal ${reversalId}` : ''}`);
  });
}

async function giveBack(r: RefundRow, error: string): Promise<void> {
  await db().begin(async (tx) => {
    await tx`update refunds set status = 'failed', error = ${error}, updated_at = now() where id = ${r.id} and status = 'pending'`;
    await tx`update seller_orders set refunded_cents = refunded_cents - ${r.amount_cents}, refunded_tax_cents = refunded_tax_cents - ${r.tax_cents},
      refunded_fee_cents = refunded_fee_cents - ${r.fee_cents}, refunded_seller_cents = refunded_seller_cents - ${r.seller_cents} where id = ${r.seller_order_id}`;
  });
}

/** Refunds left pending by a crash or an outage, retried with the same idempotency keys. Run by the worker. */
export async function resumePendingRefunds(olderThanSeconds = 30): Promise<number> {
  const rows = await db()<{ id: string }[]>`select id from refunds where status = 'pending' and stripe_refund_id is null
    and updated_at < now() - make_interval(secs => ${olderThanSeconds}) order by created_at limit 20`;
  for (const { id } of rows) await settle(id).catch(() => undefined);
  return rows.length;
}

/** refund.updated / charge.refunded from Stripe: confirms the status of refunds this app created. */
export async function onRefundUpdated(refund: { id: string; status: string | null }): Promise<void> {
  const status = refund.status === 'succeeded' ? 'succeeded' : refund.status === 'failed' ? 'failed' : 'pending';
  await db()`update refunds set status = ${status}, updated_at = now() where stripe_refund_id = ${refund.id} and status <> ${status}`;
}
