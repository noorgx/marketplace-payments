/**
 * Integration harness: the local Supabase stack (supabase start), the Stripe simulator, and an HTTP server that
 * feeds the simulator's signed webhooks into the same functions the Next.js routes use. The worker is driven by
 * calling drainOnce(), so tests decide when queued events run.
 */
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../..');
export const SIM_PORT = 12198;
export const HOOK_PORT = 3998;
export const SIM = `http://127.0.0.1:${SIM_PORT}`;

function supabaseEnv(): Record<string, string> {
  const bin = path.join(ROOT, 'web/node_modules/.bin/supabase');
  const out = execSync(`"${bin}" status -o env`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return Object.fromEntries(out.split('\n').map((l) => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map((m) => [m![1], m![2]]));
}

const s = supabaseEnv();
Object.assign(process.env, {
  DATABASE_URL: s.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
  NEXT_PUBLIC_SUPABASE_URL: s.API_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: s.ANON_KEY ?? s.PUBLISHABLE_KEY,
  STRIPE_SECRET_KEY: 'sk_test_local_only',
  STRIPE_WEBHOOK_SECRET: 'whsec_local_only',
  STRIPE_API_BASE: SIM,
  APP_URL: 'http://localhost:3000',
  PLATFORM_FEE_BPS: '1000',
  PAYOUT_RELEASE_DAYS: '14',
});

let sim: ChildProcess | undefined;
let hooks: http.Server | undefined;
export const delivered: { path: string; status: number }[] = [];

export async function startStack(): Promise<void> {
  const { snapshotWebhook, thinWebhook } = await import('@/server/webhook');
  hooks = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const fn = req.url === '/api/stripe/webhook-v2' ? thinWebhook : snapshotWebhook;
      const r = await fn(raw, (req.headers['stripe-signature'] as string) ?? null).catch((e) => ({ status: 500, body: String(e) }));
      delivered.push({ path: req.url ?? '', status: r.status });
      res.writeHead(r.status).end(r.body);
    });
  });
  await new Promise<void>((ok) => hooks!.listen(HOOK_PORT, '127.0.0.1', ok));
  sim = spawn(process.execPath, [path.join(ROOT, 'sim/server.mjs')], {
    env: { ...process.env, PORT: String(SIM_PORT), PUBLIC_URL: SIM, WEBHOOK_URL: `http://127.0.0.1:${HOOK_PORT}/api/stripe/webhook`, STRIPE_WEBHOOK_SECRET: 'whsec_local_only' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${SIM}/health`)).ok) return; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('simulator did not start');
}

export async function stopStack(): Promise<void> {
  sim?.kill();
  await new Promise<void>((ok) => (hooks ? hooks.close(() => ok()) : ok()));
  const { db } = await import('@/lib/db');
  await db().end({ timeout: 1 });
}

export async function simPost<T = any>(p: string, body: unknown = {}): Promise<T> {
  const r = await fetch(SIM + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json() as Promise<T>;
}
export const simState = () => fetch(`${SIM}/sim/state`).then((r) => r.json());

export async function resetAll(): Promise<void> {
  const { db } = await import('@/lib/db');
  await simPost('/sim/reset');
  await db()`truncate ledger_entries, refunds, disputes, order_items, seller_orders, orders, products, sellers, profiles, stripe_events restart identity cascade`;
  await db()`select pgmq.purge_queue('stripe_events')`;
  await db()`select pgmq.purge_queue('stripe_events_dlq')`;
  await db()`delete from auth.users where email like '%@it.test'`;
  delivered.length = 0;
}

/** Runs the worker until the queue stays empty and every webhook the simulator sent has arrived. */
export async function settle(ms = 4000): Promise<void> {
  const { drainOnce } = await import('@/server/worker');
  const { db } = await import('@/lib/db');
  const end = Date.now() + ms;
  let quiet = 0;
  while (Date.now() < end) {
    const n = await drainOnce(20);
    const [{ waiting }] = await db()<{ waiting: number }[]>`select count(*)::int as waiting from pgmq.q_stripe_events where vt <= now()`;
    quiet = n === 0 && waiting === 0 ? quiet + 1 : 0;
    if (quiet >= 4) return;
    await new Promise((r) => setTimeout(r, 120));
  }
}

export async function user(email: string): Promise<{ id: string; email: string }> {
  const { db } = await import('@/lib/db');
  const [u] = await db()<{ id: string }[]>`insert into auth.users (id, email) values (gen_random_uuid(), ${email}) returning id`;
  return { id: u.id, email };
}

/** A seller with an onboarded Stripe account and products. */
export async function seller(name: string, products: { title: string; price: number; shipping?: number; stock?: number }[]) {
  const { becomeSeller } = await import('@/server/sellers');
  const { db } = await import('@/lib/db');
  const u = await user(`${name.toLowerCase().replace(/\W+/g, '')}@it.test`);
  const sellerId = await becomeSeller(u, name);
  const [{ stripe_account_id }] = await db()<{ stripe_account_id: string }[]>`select stripe_account_id from sellers where id = ${sellerId}`;
  await simPost('/sim/onboard', { account: stripe_account_id });
  await settle();
  const ids: string[] = [];
  for (const p of products) {
    const [row] = await db()<{ id: string }[]>`insert into products (seller_id, title, price_cents, shipping_cents, stock)
      values (${sellerId}, ${p.title}, ${p.price}, ${p.shipping ?? 0}, ${p.stock ?? 10}) returning id`;
    ids.push(row.id);
  }
  return { sellerId, accountId: stripe_account_id, userId: u.id, products: ids };
}

/** Starts checkout and pays it in the simulator (card defaults to the one that succeeds). */
export async function buy(buyer: { id: string; email: string }, cart: { productId: string; quantity: number }[], card = '4242424242424242') {
  const { startCheckout } = await import('@/server/checkout');
  const { db } = await import('@/lib/db');
  const { orderId } = await startCheckout(buyer, cart);
  const [{ checkout_session_id }] = await db()<{ checkout_session_id: string }[]>`select checkout_session_id from orders where id = ${orderId}`;
  const paid = await simPost('/sim/pay', { session: checkout_session_id, card });
  await settle();
  return { orderId, sessionId: checkout_session_id, ...paid };
}
