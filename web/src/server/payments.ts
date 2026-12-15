import type Stripe from 'stripe';
import { splitOrder, type Line } from '@/domain/money';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { stripe } from '@/lib/stripe';
import { post } from './ledger';
import { releaseOrder } from './checkout';

/**
 * checkout.session.completed: the order is paid. Tax per line comes from Stripe Tax; the split per seller is recorded
 * and posted to the ledger. Safe to run twice: a paid order is left alone.
 */
export async function onCheckoutCompleted(session: Stripe.Checkout.Session): Promise<void> {
  const orderId = session.metadata?.order_id ?? session.client_reference_id;
  if (!orderId) throw new Error(`checkout session ${session.id} has no order id`);
  if (session.payment_status !== 'paid') return;   // async methods complete later; this marketplace takes cards only

  // Stripe calls first, outside the transaction.
  const lineItems = await stripe().checkout.sessions.listLineItems(session.id, { limit: 100 });
  const pi = await stripe().paymentIntents.retrieve(session.payment_intent as string);
  const chargeId = typeof pi.latest_charge === 'string' ? pi.latest_charge : pi.latest_charge?.id;
  if (!chargeId) throw new Error(`payment intent ${pi.id} has no charge yet`);

  await db().begin(async (tx) => {
    const [order] = await tx<{ status: string }[]>`select status from orders where id = ${orderId} for update`;
    if (!order) throw new Error(`order ${orderId} not found`);
    if (order.status !== 'pending_payment') return;   // already handled (duplicate or late event)

    const items = await tx<{ id: string; seller_order_id: string; unit_cents: number; quantity: number }[]>`
      select id, seller_order_id, unit_cents, quantity from order_items where order_id = ${orderId} order by seller_order_id, id`;
    const sellerOrders = await tx<{ id: string; shipping_cents: number }[]>`
      select id, shipping_cents from seller_orders where order_id = ${orderId} order by id`;
    const shipped = sellerOrders.filter((s) => s.shipping_cents > 0);

    const stripeLines = lineItems.data;
    if (stripeLines.length !== items.length + shipped.length) throw new Error(`order ${orderId}: Stripe has ${stripeLines.length} lines, expected ${items.length + shipped.length}`);

    const lines: Line[] = [];
    items.forEach((it, i) => {
      const s = stripeLines[i];
      if (s.price?.unit_amount !== it.unit_cents || s.quantity !== it.quantity) throw new Error(`order ${orderId}: line ${i} does not match item ${it.id}`);
      lines.push({ sellerId: it.seller_order_id, unitAmount: it.unit_cents, quantity: it.quantity, tax: s.amount_tax });
    });
    const shipping: Record<string, number> = {};
    shipped.forEach((so, j) => {
      const s = stripeLines[items.length + j];
      if (s.amount_subtotal !== so.shipping_cents) throw new Error(`order ${orderId}: shipping line for ${so.id} does not match`);
      shipping[so.id] = so.shipping_cents;
      lines.push({ sellerId: so.id, unitAmount: 0, quantity: 1, tax: s.amount_tax });   // shipping VAT belongs to that seller order
    });

    const split = splitOrder({ lines, shipping, feeBps: env().PLATFORM_FEE_BPS });
    if (split.total !== session.amount_total) throw new Error(`order ${orderId}: split total ${split.total} differs from Stripe's ${session.amount_total}`);

    const taxTotal = Object.values(split.sellers).reduce((n, s) => n + s.tax, 0);
    await tx`update orders set status = 'paid', paid_at = now(), total_cents = ${split.total}, tax_cents = ${taxTotal},
      payment_intent_id = ${pi.id}, charge_id = ${chargeId} where id = ${orderId}`;
    for (const [i, it] of items.entries()) await tx`update order_items set tax_cents = ${stripeLines[i].amount_tax} where id = ${it.id}`;
    for (const [soId, s] of Object.entries(split.sellers)) {
      await tx`update seller_orders set status = 'paid', subtotal_cents = ${s.subtotal}, shipping_cents = ${s.shipping}, tax_cents = ${s.tax},
        fee_cents = ${s.fee}, payout_cents = ${s.payout} where id = ${soId}`;
    }

    await post(tx, `paid:${orderId}`, orderId, [
      { account: 'buyer_payments', amount: -split.total },
      ...Object.entries(split.sellers).flatMap(([soId, s]) => [
        { account: 'platform_fees' as const, amount: s.fee, seller_order_id: soId },
        { account: 'tax_payable' as const, amount: s.tax, seller_order_id: soId },
        { account: 'seller_payable' as const, amount: s.payout, seller_order_id: soId },
      ]),
    ], `Paid by card, ${pi.id}`);
  });
}

/** checkout.session.expired: the buyer never paid; stock goes back. */
export async function onCheckoutExpired(session: Stripe.Checkout.Session): Promise<void> {
  const orderId = session.metadata?.order_id ?? session.client_reference_id;
  if (orderId) await releaseOrder(orderId);
}
