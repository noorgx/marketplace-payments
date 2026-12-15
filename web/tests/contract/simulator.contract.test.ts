import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import qs from 'qs';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkRequest, checkResponse, unknownParams } from './stripe-contract';

// Runs a whole marketplace flow through stripe-node against the simulator, records every HTTP call, and checks each
// response against Stripe's own schema. If the simulator drifts from Stripe, this fails.
const PORT = 12199;
const BASE = `http://127.0.0.1:${PORT}`;
const ROUTES: [RegExp, string][] = [
  [/^\/v2\/core\/accounts$/, '/v2/core/accounts'], [/^\/v2\/core\/accounts\/[^/]+$/, '/v2/core/accounts/{id}'],
  [/^\/v2\/core\/account_links$/, '/v2/core/account_links'], [/^\/v1\/checkout\/sessions$/, '/v1/checkout/sessions'],
  [/^\/v1\/checkout\/sessions\/[^/]+\/line_items$/, '/v1/checkout/sessions/{session}/line_items'],
  [/^\/v1\/checkout\/sessions\/[^/]+$/, '/v1/checkout/sessions/{session}'], [/^\/v1\/payment_intents\/[^/]+$/, '/v1/payment_intents/{intent}'],
  [/^\/v1\/charges\/[^/]+$/, '/v1/charges/{charge}'], [/^\/v1\/transfers$/, '/v1/transfers'],
  [/^\/v1\/transfers\/[^/]+\/reversals$/, '/v1/transfers/{id}/reversals'], [/^\/v1\/transfers\/[^/]+$/, '/v1/transfers/{transfer}'],
  [/^\/v1\/refunds$/, '/v1/refunds'], [/^\/v1\/disputes\/[^/]+$/, '/v1/disputes/{dispute}'], [/^\/v1\/balance$/, '/v1/balance'],
];

type Call = { route: string; method: string; status: number; request: Record<string, unknown>; response: unknown };
const calls: Call[] = [];
let sim: ChildProcess;

const recordingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const route = ROUTES.find(([re]) => re.test(url.pathname))?.[1];
  const raw = typeof init?.body === 'string' ? init.body : '';
  const request = raw.startsWith('{') ? JSON.parse(raw) : (qs.parse(raw) as Record<string, unknown>);
  if (route) calls.push({ route, method: (init?.method ?? 'GET').toLowerCase(), status: res.status, request, response: await res.clone().json() });
  return res;
};

const stripe = new Stripe('sk_test_contract', { host: '127.0.0.1', port: PORT, protocol: 'http', httpClient: Stripe.createFetchHttpClient(recordingFetch), maxNetworkRetries: 0 });
const post = (p: string, body: unknown) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

beforeAll(async () => {
  sim = spawn(process.execPath, [path.resolve(__dirname, '../../../sim/server.mjs')], { env: { ...process.env, PORT: String(PORT), WEBHOOK_URL: 'http://127.0.0.1:9/none' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }

  const account = await stripe.v2.core.accounts.create({ contact_email: 'clay@test.local', display_name: 'Clay Studio', dashboard: 'express',
    identity: { country: 'GB' }, defaults: { currency: 'gbp', responsibilities: { fees_collector: 'application', losses_collector: 'application' } },
    configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } } });
  await stripe.v2.core.accountLinks.create({ account: account.id, use_case: { type: 'account_onboarding',
    account_onboarding: { return_url: 'http://localhost:3000/seller', refresh_url: 'http://localhost:3000/seller/onboard' } } });
  await post('/sim/onboard', { account: account.id });
  await stripe.v2.core.accounts.retrieve(account.id);
  const session = await stripe.checkout.sessions.create({ mode: 'payment', success_url: 'http://localhost:3000/orders/x?paid=1', client_reference_id: 'order-1',
    payment_intent_data: { transfer_group: 'order_1' }, automatic_tax: { enabled: true, liability: { type: 'self' } }, metadata: { order_id: 'order-1' },
    line_items: [{ quantity: 2, price_data: { currency: 'gbp', unit_amount: 1999, tax_behavior: 'exclusive', product_data: { name: 'Mug', tax_code: 'txcd_99999999' } } }] });
  await stripe.checkout.sessions.listLineItems(session.id);
  const paid = await post('/sim/pay', { session: session.id });
  await stripe.checkout.sessions.retrieve(session.id);
  await stripe.paymentIntents.retrieve(paid.payment_intent);
  await stripe.charges.retrieve(paid.charge);
  const transfer = await stripe.transfers.create({ amount: 3000, currency: 'gbp', destination: account.id, source_transaction: paid.charge, transfer_group: 'order_1' });
  await stripe.transfers.retrieve(transfer.id);
  await stripe.transfers.createReversal(transfer.id, { amount: 1000 });
  await stripe.refunds.create({ charge: paid.charge, amount: 1000, reason: 'requested_by_customer' });
  await stripe.balance.retrieve();
  await stripe.balance.retrieve({}, { stripeAccount: account.id });
}, 30_000);

afterAll(() => sim?.kill());

describe('simulator speaks Stripe', () => {
  it('covered every operation the app uses', () => {
    const seen = new Set(calls.map((c) => `${c.method} ${c.route}`));
    expect([...seen].sort()).toEqual(expect.arrayContaining(['post /v2/core/accounts', 'post /v2/core/account_links', 'post /v1/checkout/sessions',
      'post /v1/transfers', 'post /v1/transfers/{id}/reversals', 'post /v1/refunds', 'get /v1/balance']));
  });

  it('answers in the shapes of the official schema', () => {
    const bad = calls.map((c) => ({ c, r: checkResponse(c.route, c.method, c.response, c.status) })).filter((x) => !x.r.ok);
    expect(bad.map((x) => `${x.c.method} ${x.c.route}: ${x.r.errors.join('; ')}`)).toEqual([]);
  });

  it('the requests stripe-node sent are valid for the schema', () => {
    const bad = calls.map((c) => ({ c, r: checkRequest(c.route, c.method, c.request) })).filter((x) => !x.r.ok);
    expect(bad.map((x) => `${x.c.method} ${x.c.route}: ${x.r.errors.join('; ')}`)).toEqual([]);
  });

  it('the requests stripe-node sent only use parameters the schema has', () => {
    const extra = calls.flatMap((c) => unknownParams(c.route, c.method, c.request).map((p) => `${c.method} ${c.route}: ${p}`));
    expect(extra).toEqual([]);
  });
});

describe('the contract checker itself', () => {
  it('rejects a transfer missing required fields', () => {
    expect(checkResponse('/v1/transfers', 'post', { id: 'tr_1', object: 'transfer' }).ok).toBe(false);
  });
  it('flags an unknown parameter', () => {
    expect(unknownParams('/v1/transfers', 'post', { amount: 1, currency: 'gbp', destination: 'acct_1', destinaton: 'typo' })).toEqual(['destinaton']);
  });
});
