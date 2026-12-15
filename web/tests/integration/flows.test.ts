import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buy, delivered, resetAll, seller, settle, simPost, simState, startStack, stopStack, user } from './harness';

const db = async () => (await import('@/lib/db')).db();
const ledgerSum = async (orderId?: string) => {
  const sql = await db();
  const [r] = orderId
    ? await sql<{ n: number }[]>`select coalesce(sum(amount_cents), 0)::int as n from ledger_entries where order_id = ${orderId}`
    : await sql<{ n: number }[]>`select coalesce(sum(amount_cents), 0)::int as n from ledger_entries`;
  return r.n;
};
const account = async (orderId: string, name: string) => {
  const [r] = await (await db())<{ n: number }[]>`select coalesce(sum(amount_cents), 0)::int as n from ledger_entries where order_id = ${orderId} and account = ${name}`;
  return r.n;
};
const sellerBalance = async (accountId: string) => (await simState()).accounts.find((a: any) => a.id === accountId).balance.available as number;

beforeAll(startStack, 60_000);
afterAll(stopStack);
beforeEach(resetAll);

describe('onboarding', () => {
  it('a seller is active once Stripe says transfers are enabled (thin v2 event)', async () => {
    const s = await seller('Clay Studio', []);
    const [row] = await (await db())<{ status: string }[]>`select status from sellers where id = ${s.sellerId}`;
    expect(row.status).toBe('active');
    expect(delivered.some((d) => d.path === '/api/stripe/webhook-v2' && d.status === 200)).toBe(true);
  });
});

describe('checkout across two sellers', () => {
  it('splits the payment per seller with Stripe Tax and posts a balanced ledger', async () => {
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 1999, shipping: 495 }]);
    const b = await seller('Oak & Iron', [{ title: 'Board', price: 4500 }]);
    const buyer = await user('ana@it.test');
    const { orderId } = await buy(buyer, [{ productId: a.products[0], quantity: 2 }, { productId: b.products[0], quantity: 1 }]);

    const sql = await db();
    const [o] = await sql<{ status: string; total_cents: number; tax_cents: number }[]>`select status, total_cents, tax_cents from orders where id = ${orderId}`;
    expect(o).toEqual({ status: 'paid', total_cents: 3998 + 495 + 4500 + 899 + 900, tax_cents: 899 + 900 });   // 20% VAT on goods and shipping
    const sos = await sql<{ seller_id: string; fee_cents: number; payout_cents: number; tax_cents: number }[]>`select seller_id, fee_cents, payout_cents, tax_cents from seller_orders where order_id = ${orderId} order by fee_cents`;
    expect(sos.map((x) => [x.fee_cents, x.payout_cents, x.tax_cents])).toEqual([[449, 4044, 899], [450, 4050, 900]]);
    expect(await ledgerSum(orderId)).toBe(0);
    expect(await account(orderId, 'buyer_payments')).toBe(-o.total_cents);
  });

  it('a duplicated or out-of-order event delivery changes nothing', async () => {
    await simPost('/sim/faults', { duplicateEvents: true, shuffleEvents: true });
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 1999 }]);
    const { orderId } = await buy(await user('ana@it.test'), [{ productId: a.products[0], quantity: 1 }]);
    await settle();
    const sql = await db();
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from ledger_entries where order_id = ${orderId}`;
    expect(n).toBe(4);   // one posting: buyer, fee, tax, seller
    expect(delivered.filter((d) => d.status === 200).length).toBeGreaterThan((await sql<{ n: number }[]>`select count(*)::int as n from stripe_events`)[0].n);
  });

  it('never sells more than the stock under concurrent checkouts', async () => {
    const { startCheckout } = await import('@/server/checkout');
    const a = await seller('Clay Studio', [{ title: 'Last mugs', price: 1500, stock: 5 }]);
    const buyers = await Promise.all(Array.from({ length: 20 }, (_, i) => user(`b${i}@it.test`)));
    const results = await Promise.allSettled(buyers.map((b) => startCheckout(b, [{ productId: a.products[0], quantity: 1 }])));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    const [p] = await (await db())<{ stock: number }[]>`select stock from products where id = ${a.products[0]}`;
    expect(p.stock).toBe(0);
  });

  it('an expired checkout gives the stock back', async () => {
    const { startCheckout } = await import('@/server/checkout');
    const { stripe } = await import('@/lib/stripe');
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 1500, stock: 3 }]);
    const { orderId } = await startCheckout(await user('ana@it.test'), [{ productId: a.products[0], quantity: 2 }]);
    const sql = await db();
    const [{ checkout_session_id }] = await sql<{ checkout_session_id: string }[]>`select checkout_session_id from orders where id = ${orderId}`;
    await stripe().checkout.sessions.expire(checkout_session_id);
    await settle();
    const [p] = await sql<{ stock: number }[]>`select stock from products where id = ${a.products[0]}`;
    const [o] = await sql<{ status: string }[]>`select status from orders where id = ${orderId}`;
    expect([p.stock, o.status]).toEqual([3, 'expired']);
  });
});

describe('payouts held until delivery', () => {
  it('pays the seller only after the buyer confirms delivery, exactly once', async () => {
    const { markShipped, confirmDelivery, releasePayout, releaseDue } = await import('@/server/payouts');
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 1999, shipping: 495 }]);
    const buyer = await user('ana@it.test');
    const { orderId } = await buy(buyer, [{ productId: a.products[0], quantity: 1 }]);
    const sql = await db();
    const [so] = await sql<{ id: string; payout_cents: number }[]>`select id, payout_cents from seller_orders where order_id = ${orderId}`;

    expect(await releaseDue()).toBe(0);
    await markShipped(a.sellerId, so.id, 'RM123456789GB');
    expect(await releasePayout(so.id)).toBe('not_due');            // 14 days, or delivery
    expect(await sellerBalance(a.accountId)).toBe(0);

    await confirmDelivery(buyer.id, so.id);
    expect(await sellerBalance(a.accountId)).toBe(so.payout_cents);
    expect(await releasePayout(so.id)).toBe('done_already');
    expect((await simState()).transfers).toHaveLength(1);
    expect(await account(orderId, 'seller_transfers')).toBe(so.payout_cents);
    expect(await ledgerSum(orderId)).toBe(0);
  });

  it('pays out automatically when the release time passes without confirmation', async () => {
    const { markShipped, releaseDue } = await import('@/server/payouts');
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 1999 }]);
    const { orderId } = await buy(await user('ana@it.test'), [{ productId: a.products[0], quantity: 1 }]);
    const sql = await db();
    const [so] = await sql<{ id: string; payout_cents: number }[]>`select id, payout_cents from seller_orders where order_id = ${orderId}`;
    await markShipped(a.sellerId, so.id, 'RM123456789GB');
    await sql`update seller_orders set release_after = now() - interval '1 minute' where id = ${so.id}`;   // 14 days later
    expect(await releaseDue()).toBe(1);
    expect(await sellerBalance(a.accountId)).toBe(so.payout_cents);
  });

  it('a dropped connection on the transfer is retried with the same idempotency key: one transfer', async () => {
    const { markShipped, confirmDelivery } = await import('@/server/payouts');
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 1999 }]);
    const buyer = await user('ana@it.test');
    const { orderId } = await buy(buyer, [{ productId: a.products[0], quantity: 1 }]);
    const [so] = await (await db())<{ id: string; payout_cents: number }[]>`select id, payout_cents from seller_orders where order_id = ${orderId}`;
    await markShipped(a.sellerId, so.id, 'RM123456789GB');
    await simPost('/sim/faults', { transferErrors: 1 });
    await confirmDelivery(buyer.id, so.id);
    const st = await simState();
    expect(st.transfers).toHaveLength(1);
    expect(await sellerBalance(a.accountId)).toBe(so.payout_cents);
  });
});

describe('refunds', () => {
  it('before payout: the buyer is refunded and the seller is later paid only the rest', async () => {
    const { refundSellerOrder } = await import('@/server/refunds');
    const { markShipped, confirmDelivery } = await import('@/server/payouts');
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 2000 }]);
    const buyer = await user('ana@it.test');
    const { orderId } = await buy(buyer, [{ productId: a.products[0], quantity: 2 }]);   // 4000 + 800 VAT
    const sql = await db();
    const [so] = await sql<{ id: string }[]>`select id from seller_orders where order_id = ${orderId}`;
    await refundSellerOrder(so.id, 2400, 'one mug arrived broken', { sellerId: a.sellerId });   // half
    await markShipped(a.sellerId, so.id, 'RM123456789GB');
    await confirmDelivery(buyer.id, so.id);
    expect(await sellerBalance(a.accountId)).toBe(1800);              // 3600 payout, half refunded
    expect((await simState()).charges[0].refunded).toBe(2400);
    expect(await ledgerSum(orderId)).toBe(0);
  });

  it('after payout: the seller share is reversed, then the buyer refunded in full', async () => {
    const { refundSellerOrder } = await import('@/server/refunds');
    const { markShipped, confirmDelivery } = await import('@/server/payouts');
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 2000 }]);
    const buyer = await user('ana@it.test');
    const { orderId } = await buy(buyer, [{ productId: a.products[0], quantity: 1 }]);
    const sql = await db();
    const [so] = await sql<{ id: string }[]>`select id from seller_orders where order_id = ${orderId}`;
    await markShipped(a.sellerId, so.id, 'RM123456789GB');
    await confirmDelivery(buyer.id, so.id);
    expect(await sellerBalance(a.accountId)).toBe(1800);
    await refundSellerOrder(so.id, 2400, 'not as described', { sellerId: a.sellerId });
    const st = await simState();
    expect([st.transfers[0].reversed, st.charges[0].refunded, await sellerBalance(a.accountId)]).toEqual([1800, 2400, 0]);
    const [o] = await sql<{ status: string }[]>`select status from orders where id = ${orderId}`;
    expect(o.status).toBe('refunded');
    expect(await ledgerSum(orderId)).toBe(0);
    expect(await account(orderId, 'platform_fees')).toBe(0);
    expect(await account(orderId, 'tax_payable')).toBe(0);
  });

  it('refuses more than was paid and a refund by another seller', async () => {
    const { refundSellerOrder } = await import('@/server/refunds');
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 2000 }]);
    const b = await seller('Oak & Iron', []);
    const { orderId } = await buy(await user('ana@it.test'), [{ productId: a.products[0], quantity: 1 }]);
    const [so] = await (await db())<{ id: string }[]>`select id from seller_orders where order_id = ${orderId}`;
    await expect(refundSellerOrder(so.id, 2401, 'x', { sellerId: a.sellerId })).rejects.toThrow(/more than/);
    await expect(refundSellerOrder(so.id, 100, 'x', { sellerId: b.sellerId })).rejects.toThrow(/Only the seller/);
  });
});

describe('disputes', () => {
  it('holds the payout while open; a won dispute releases it', async () => {
    const { markShipped, confirmDelivery, releaseDue } = await import('@/server/payouts');
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 2000 }]);
    const buyer = await user('ana@it.test');
    const { orderId } = await buy(buyer, [{ productId: a.products[0], quantity: 1 }], '4000000000000259');
    await new Promise((r) => setTimeout(r, 1800));   // the simulator opens the dispute 1.5 s after payment
    await settle();
    const sql = await db();
    const [so] = await sql<{ id: string; hold_reason: string | null }[]>`select id, hold_reason from seller_orders where order_id = ${orderId}`;
    expect(so.hold_reason).toMatch(/^dispute dp_/);
    await markShipped(a.sellerId, so.id, 'RM123456789GB');
    await confirmDelivery(buyer.id, so.id);
    expect(await sellerBalance(a.accountId)).toBe(0);                 // held

    const [d] = await sql<{ stripe_dispute_id: string }[]>`select stripe_dispute_id from disputes where order_id = ${orderId}`;
    await simPost(`/sim/disputes/${d.stripe_dispute_id}/close`, { outcome: 'won' });
    await settle();
    expect(await releaseDue()).toBe(1);
    expect(await sellerBalance(a.accountId)).toBe(1800);
    expect(await account(orderId, 'dispute_losses')).toBe(0);
    expect(await ledgerSum(orderId)).toBe(0);
  });

  it('a dispute after payout claws the transfer back; a lost dispute books the loss', async () => {
    const { markShipped, confirmDelivery, releaseDue } = await import('@/server/payouts');
    const a = await seller('Clay Studio', [{ title: 'Mug', price: 2000 }]);
    const buyer = await user('ana@it.test');
    const { orderId } = await buy(buyer, [{ productId: a.products[0], quantity: 1 }], '4000000000000259');
    const sql = await db();
    const [so] = await sql<{ id: string }[]>`select id from seller_orders where order_id = ${orderId}`;
    await markShipped(a.sellerId, so.id, 'RM123456789GB');
    await confirmDelivery(buyer.id, so.id);                           // paid out before the dispute arrives
    expect(await sellerBalance(a.accountId)).toBe(1800);
    await new Promise((r) => setTimeout(r, 1800));
    await settle();
    expect(await sellerBalance(a.accountId)).toBe(0);                 // reversed

    const [d] = await sql<{ stripe_dispute_id: string }[]>`select stripe_dispute_id from disputes where order_id = ${orderId}`;
    await simPost(`/sim/disputes/${d.stripe_dispute_id}/close`, { outcome: 'lost' });
    await settle();
    expect(await releaseDue()).toBe(0);
    const [row] = await sql<{ status: string }[]>`select status from seller_orders where id = ${so.id}`;
    expect(row.status).toBe('disputed');
    expect(await account(orderId, 'dispute_losses')).toBe(2400 + 1500);
    expect(await ledgerSum(orderId)).toBe(0);
  });
});

describe('webhooks and the worker', () => {
  it('rejects a bad signature and an old timestamp', async () => {
    const { snapshotWebhook } = await import('@/server/webhook');
    const crypto = await import('node:crypto');
    const body = JSON.stringify({ id: 'evt_x', object: 'event', type: 'charge.succeeded', data: { object: {} } });
    const sig = (t: number) => `t=${t},v1=${crypto.createHmac('sha256', 'whsec_local_only').update(`${t}.${body}`).digest('hex')}`;
    expect((await snapshotWebhook(body, 't=1,v1=deadbeef')).status).toBe(400);
    expect((await snapshotWebhook(body, sig(Math.floor(Date.now() / 1000) - 600))).status).toBe(400);
    expect((await snapshotWebhook(body, sig(Math.floor(Date.now() / 1000)))).status).toBe(200);
  });

  it('a handler that keeps failing ends in the dead letter queue after 5 reads', async () => {
    const { receive } = await import('@/server/events');
    const { drainOnce } = await import('@/server/worker');
    const sql = await db();
    await receive({ id: 'evt_orphan', type: 'charge.dispute.created' }, { id: 'evt_orphan', type: 'charge.dispute.created', data: { object: { id: 'dp_x', charge: 'ch_missing', amount: 100, reason: 'fraudulent', status: 'needs_response' } } });
    for (let i = 0; i < 6; i++) {
      await sql`update pgmq.q_stripe_events set vt = now()`;          // skip the backoff wait
      await drainOnce();
    }
    const [{ dlq }] = await sql<{ dlq: number }[]>`select count(*)::int as dlq from pgmq.q_stripe_events_dlq`;
    const [ev] = await sql<{ attempts: number; last_error: string }[]>`select attempts, last_error from stripe_events where id = 'evt_orphan'`;
    expect(dlq).toBe(1);
    expect(ev.attempts).toBe(5);
    expect(ev.last_error).toMatch(/no order for charge/);
  });
});
