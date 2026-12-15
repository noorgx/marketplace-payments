import type Stripe from 'stripe';
import { refundSplit } from '@/domain/refund';
import { db } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { post } from './ledger';

const DISPUTE_FEE_CENTS = 1500;   // Stripe's dispute fee in GB, taken from the platform balance

/**
 * charge.dispute.created: under separate charges and transfers the platform balance is debited. Every seller order in
 * the payment is held; a seller already paid has the rest of their transfer reversed (seller terms make sellers liable
 * for disputes on their goods), and the payout attempt number moves on so a later payout gets a new idempotency key.
 */
export async function onDisputeCreated(d: Stripe.Dispute): Promise<void> {
  const chargeId = typeof d.charge === 'string' ? d.charge : d.charge.id;
  const [order] = await db()<{ id: string }[]>`select id from orders where charge_id = ${chargeId}`;
  if (!order) throw new Error(`dispute ${d.id}: no order for charge ${chargeId}`);
  const inserted = await db()`insert into disputes (order_id, stripe_dispute_id, amount_cents, reason, status)
    values (${order.id}, ${d.id}, ${d.amount}, ${d.reason}, ${d.status}) on conflict (stripe_dispute_id) do nothing returning id`;
  if (!inserted.length) return;
  await db().begin((tx) => post(tx, `dispute-fee:${d.id}`, order.id, [
    { account: 'dispute_losses', amount: DISPUTE_FEE_CENTS }, { account: 'platform_fees', amount: -DISPUTE_FEE_CENTS }], `Dispute ${d.id}: fee taken`));

  const sos = await db()<{ id: string }[]>`select id from seller_orders where order_id = ${order.id} and status not in ('refunded', 'expired') order by id`;
  for (const { id } of sos) {
    await db().begin(async (tx) => {
      const [so] = await tx<{ id: string; transfer_id: string | null; payout_cents: number; refunded_seller_cents: number; payout_attempt: number }[]>`
        select id, transfer_id, payout_cents, refunded_seller_cents, payout_attempt from seller_orders where id = ${id} for update`;
      await tx`update seller_orders set hold_reason = ${`dispute ${d.id}`} where id = ${so.id}`;
      const back = so.payout_cents - so.refunded_seller_cents;
      if (!so.transfer_id || back <= 0) return;
      try {
        const rev = await stripe().transfers.createReversal(so.transfer_id, { amount: back, metadata: { dispute: d.id } }, { idempotencyKey: `dispute-${d.id}-${so.id}` });
        await tx`update seller_orders set transfer_id = null, status = 'delivered', payout_attempt = payout_attempt + 1 where id = ${so.id}`;
        await tx`update disputes set reversal_ids = array_append(reversal_ids, ${rev.id}) where stripe_dispute_id = ${d.id}`;
        await post(tx, `dispute-reversal:${d.id}:${so.id}`, order.id, [
          { account: 'seller_transfers', amount: -back, seller_order_id: so.id },
          { account: 'seller_payable', amount: back, seller_order_id: so.id },
        ], `Dispute ${d.id}: transfer reversed (${rev.id})`);
      } catch (e) {
        if ((e as { code?: string }).code !== 'balance_insufficient') throw e;
        // The seller already withdrew it: the platform carries the loss; the hold stays so nothing more goes out.
      }
    });
  }
}

/** charge.dispute.closed: won releases the holds and returns the fee; lost books the disputed amount as a loss. */
export async function onDisputeClosed(d: Stripe.Dispute): Promise<void> {
  const [row] = await db()<{ order_id: string; status: string }[]>`select order_id, status from disputes where stripe_dispute_id = ${d.id}`;
  if (!row) throw new Error(`dispute ${d.id} closed before it was recorded`);
  if (['won', 'lost'].includes(row.status)) return;
  await db()`update disputes set status = ${d.status}, closed_at = now() where stripe_dispute_id = ${d.id}`;
  const held = await db()<{ id: string }[]>`select id from seller_orders where order_id = ${row.order_id} and hold_reason = ${`dispute ${d.id}`} order by id`;

  if (d.status === 'won') {
    await db()`update seller_orders set hold_reason = null where order_id = ${row.order_id} and hold_reason = ${`dispute ${d.id}`}`;
    await db().begin((tx) => post(tx, `dispute-fee-back:${d.id}`, row.order_id, [
      { account: 'dispute_losses', amount: -DISPUTE_FEE_CENTS }, { account: 'platform_fees', amount: DISPUTE_FEE_CENTS }], `Dispute ${d.id} won: fee returned`));
    return;
  }

  for (const { id } of held) {
    await db().begin(async (tx) => {
      const [so] = await tx<{ id: string; subtotal_cents: number; shipping_cents: number; tax_cents: number; fee_cents: number; payout_cents: number; refunded_cents: number;
        refunded_tax_cents: number; refunded_fee_cents: number; refunded_seller_cents: number; transfer_id: string | null }[]>`select * from seller_orders where id = ${id} for update`;
      const left = so.subtotal_cents + so.shipping_cents + so.tax_cents - so.refunded_cents;
      if (left <= 0) return;
      const s = refundSplit({ subtotal: so.subtotal_cents, shipping: so.shipping_cents, tax: so.tax_cents, fee: so.fee_cents, payout: so.payout_cents,
        refunded: so.refunded_cents, refundedTax: so.refunded_tax_cents, refundedFee: so.refunded_fee_cents, refundedSeller: so.refunded_seller_cents }, left);
      await tx`update seller_orders set status = 'disputed', refunded_cents = refunded_cents + ${left}, refunded_tax_cents = refunded_tax_cents + ${s.tax},
        refunded_fee_cents = refunded_fee_cents + ${s.fee}, refunded_seller_cents = refunded_seller_cents + ${s.seller} where id = ${so.id}`;
      await post(tx, `dispute-lost:${d.id}:${so.id}`, row.order_id, [
        { account: 'dispute_losses', amount: left, seller_order_id: so.id },
        { account: 'tax_payable', amount: -s.tax, seller_order_id: so.id },
        { account: 'platform_fees', amount: -s.fee, seller_order_id: so.id },
        { account: so.transfer_id ? 'seller_transfers' : 'seller_payable', amount: -s.seller, seller_order_id: so.id },
      ], `Dispute ${d.id} lost`);
    });
  }
}
