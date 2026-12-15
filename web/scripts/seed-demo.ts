/**
 * Demo data through the real code paths: sellers get Stripe connected accounts (simulator locally), products, a
 * buyer and an admin. Run: npx tsx --env-file=.env.local scripts/seed-demo.ts (worker and simulator running).
 * Passwords below are local test values for the local stack only.
 */
import { createClient } from '@supabase/supabase-js';
import { db } from '../src/lib/db';
import { becomeSeller, onboardingUrl } from '../src/server/sellers';

const PASSWORD = 'local-demo-pass-1';
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

async function userFor(email: string): Promise<{ id: string; email: string }> {
  const { data } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (data.user) return { id: data.user.id, email };
  const [u] = await db()<{ id: string }[]>`select id from auth.users where email = ${email}`;
  return { id: u.id, email };
}

const shops = [
  { email: 'clay@demo.test', name: 'Clay Studio', products: [
    ['Speckled stoneware mug', 'Wheel-thrown, 350 ml, dishwasher safe.', 2400, 495, 12],
    ['Pour-over dripper', 'Glazed stoneware, fits size 02 filters.', 3200, 495, 6],
    ['Serving bowl', 'Wide 24 cm bowl in oatmeal glaze.', 4800, 695, 4],
  ] },
  { email: 'oak@demo.test', name: 'Oak & Iron', products: [
    ['End-grain chopping board', 'Oak, oiled, 40 x 28 cm.', 6500, 0, 5],
    ['Walnut serving paddle', 'Hand-shaped walnut, 45 cm.', 3800, 0, 8],
  ] },
  { email: 'loom@demo.test', name: 'North Loom', products: [
    ['Wool throw', 'Undyed Shetland wool, 130 x 180 cm.', 8900, 595, 3],
    ['Linen tea towels (set of 2)', 'Washed linen, natural.', 1800, 295, 20],
  ] },
];

async function main() {
  const buyer = await userFor('buyer@demo.test');
  const ops = await userFor('ops@demo.test');
  await db()`insert into profiles (user_id, display_name, is_admin) values (${ops.id}, 'Ops', true) on conflict (user_id) do update set is_admin = true`;
  await db()`insert into profiles (user_id, display_name) values (${buyer.id}, 'Ana') on conflict do nothing`;

  for (const shop of shops) {
    const u = await userFor(shop.email);
    const sellerId = await becomeSeller(u, shop.name);
    const [{ stripe_account_id }] = await db()<{ stripe_account_id: string }[]>`select stripe_account_id from sellers where id = ${sellerId}`;
    await onboardingUrl(sellerId);   // creates the link, as the dashboard does
    await fetch(`${process.env.STRIPE_API_BASE}/sim/onboard`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: stripe_account_id }) });
    const [{ n }] = await db()<{ n: number }[]>`select count(*)::int as n from products where seller_id = ${sellerId}`;
    if (n === 0) {
      for (const [title, description, price, shipping, stock] of shop.products) {
        await db()`insert into products (seller_id, title, description, price_cents, shipping_cents, stock) values (${sellerId}, ${title}, ${description}, ${price}, ${shipping}, ${stock})`;
      }
    }
    console.log(`seller ${shop.name}: ${stripe_account_id}`);
  }
  console.log(`users: buyer@demo.test, ops@demo.test (admin), clay@/oak@/loom@demo.test (sellers); password in this file`);
  await db().end();
}

void main();
