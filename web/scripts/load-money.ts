/**
 * Money load run: N buyers check out concurrently from 3 sellers, pay in the simulator, sellers ship, buyers confirm,
 * payouts go out; 5% get a partial refund. Then reconciles the ledger against the simulator's own balances.
 * Run (simulator, worker and web app running, demo data seeded):
 *   npx tsx --env-file=.env.local scripts/load-money.ts 300 30
 */
import { db } from '../src/lib/db';
import { startCheckout } from '../src/server/checkout';
import { confirmDelivery, markShipped } from '../src/server/payouts';
import { refundSellerOrder } from '../src/server/refunds';

const [orders = 300, concurrency = 30] = process.argv.slice(2).map(Number);
const SIM = process.env.STRIPE_API_BASE!;
const sql = db();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

async function pool<T>(n: number, limit: number, fn: (i: number) => Promise<T>): Promise<PromiseSettledResult<T>[]> {
  const out: PromiseSettledResult<T>[] = new Array(n);
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < n) { const i = next++; out[i] = await fn(i).then((v) => ({ status: 'fulfilled', value: v }) as const, (e) => ({ status: 'rejected', reason: e }) as const); }
  }));
  return out;
}

async function main() {
  await sql`update products set stock = 100000`;
  const products = await sql<{ id: string }[]>`select p.id from products p join sellers s on s.id = p.seller_id where s.status = 'active' and p.active`;
  const buyers = await sql<{ id: string; email: string }[]>`select id, email from auth.users where email = 'buyer@demo.test'`;
  const buyer = buyers[0];
  const before = (await sql<{ n: number }[]>`select count(*)::int as n from orders`)[0].n;

  const checkoutMs: number[] = [];
  const t0 = Date.now();
  const placed = await pool(orders, concurrency, async (i) => {
    const cart = [products[i % products.length], products[(i * 7 + 3) % products.length]].map((p) => ({ productId: p.id, quantity: 1 + (i % 2) }));
    const s = Date.now();
    const { orderId } = await startCheckout(buyer, cart);
    checkoutMs.push(Date.now() - s);
    const [{ checkout_session_id }] = await sql<{ checkout_session_id: string }[]>`select checkout_session_id from orders where id = ${orderId}`;
    const r = await fetch(`${SIM}/sim/pay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: checkout_session_id }) });
    if (!r.ok) throw new Error(`pay ${r.status}`);
    return orderId;
  });
  const ok = placed.filter((p) => p.status === 'fulfilled').map((p) => (p as PromiseFulfilledResult<string>).value);
  const placeSeconds = (Date.now() - t0) / 1000;

  // Wait until every order is paid (webhook -> inbox -> worker).
  const waitStart = Date.now();
  for (;;) {
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from orders where id = any(${ok}::uuid[]) and status = 'pending_payment'`;
    if (n === 0 || Date.now() - waitStart > 120_000) break;
    await sleep(250);
  }
  const lag = await sql<{ s: number }[]>`select extract(epoch from (o.paid_at - e.received_at))::float as s from orders o
    join stripe_events e on e.type = 'checkout.session.completed' and e.payload->'data'->'object'->>'id' = o.checkout_session_id where o.id = any(${ok}::uuid[])`;

  // Ship, confirm, refund 5%.
  const sos = await sql<{ id: string; seller_id: string; order_id: string; buyer_id: string }[]>`select so.id, so.seller_id, so.order_id, o.buyer_id from seller_orders so
    join orders o on o.id = so.order_id where so.order_id = any(${ok}::uuid[]) and so.status = 'paid'`;
  const t1 = Date.now();
  const flows = await pool(sos.length, concurrency, async (i) => {
    const so = sos[i];
    if (i % 20 === 0) await refundSellerOrder(so.id, 500, 'load test partial refund', { sellerId: so.seller_id });
    await markShipped(so.seller_id, so.id, `RM${String(i).padStart(9, '0')}GB`);
    await confirmDelivery(so.buyer_id, so.id);
  });
  const flowSeconds = (Date.now() - t1) / 1000;
  await sleep(1500);

  // Reconcile: our ledger against Stripe's (simulator's) own numbers.
  const st = await (await fetch(`${SIM}/sim/state`)).json();
  const [l] = await sql<{ total: number; transfers: number; refunds: number; payments: number; dup: number }[]>`select
    coalesce(sum(amount_cents), 0)::int as total,
    coalesce(sum(amount_cents) filter (where account = 'seller_transfers'), 0)::int as transfers,
    coalesce(sum(amount_cents) filter (where account = 'refunds'), 0)::int as refunds,
    coalesce(-sum(amount_cents) filter (where account = 'buyer_payments'), 0)::int as payments,
    (select count(*) from (select posting_id, account, seller_order_id from ledger_entries group by 1, 2, 3 having count(*) > 1) d)::int as dup
    from ledger_entries`;
  const simTransfers = st.transfers.reduce((n: number, t: any) => n + t.amount - t.reversed, 0);
  const simRefunds = st.charges.reduce((n: number, c: any) => n + c.refunded, 0);
  const simPayments = st.charges.reduce((n: number, c: any) => n + c.amount, 0);
  const transfersPerSo = st.transfers.length;
  const [{ dlq }] = await sql<{ dlq: number }[]>`select count(*)::int as dlq from pgmq.q_stripe_events_dlq`;

  const result = {
    orders_attempted: orders, orders_placed: ok.length, failed: orders - ok.length, seller_orders: sos.length,
    checkout_p50_ms: pct(checkoutMs, 0.5), checkout_p95_ms: pct(checkoutMs, 0.95), place_rate_per_s: +(ok.length / placeSeconds).toFixed(1),
    webhook_to_paid_p95_s: +pct(lag.map((x) => x.s), 0.95).toFixed(2), ship_confirm_payout_s: +flowSeconds.toFixed(1),
    flow_failures: flows.filter((f) => f.status === 'rejected').length,
    transfers_created: transfersPerSo, ledger_sum: l.total, duplicate_postings: l.dup, dead_letters: dlq,
    reconcile: { payments: [l.payments, simPayments], transfers: [l.transfers, simTransfers], refunds: [l.refunds, simRefunds] },
    orders_before: before,
  };
  console.log(JSON.stringify(result, null, 1));
  const balanced = l.total === 0 && l.dup === 0 && l.transfers === simTransfers && l.refunds === simRefunds;
  await sql.end();
  process.exit(balanced && result.failed === 0 && result.flow_failures === 0 ? 0 : 1);
}

void main();
