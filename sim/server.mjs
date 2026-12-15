// Stripe stand-in for local runs and CI: the slice of the API this marketplace uses, with Stripe's rules where they
// matter for money (balances, idempotency keys, transfer limits, signed events). Shapes follow the official OpenAPI
// spec (checked by web/tests/contract). Not a general Stripe mock: stripe-mock is stateless and cannot run a flow.
import crypto from 'node:crypto';
import Fastify from 'fastify';
import qs from 'qs';
import templates from './stripe-templates.json' with { type: 'json' };

// Every object goes out over a template of its required fields, generated from Stripe's OpenAPI spec.
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = merge(base[k], v);
  return out;
}
const shape = (name, obj) => merge(structuredClone(templates[name]), obj);

const PORT = Number(process.env.PORT ?? 12111);
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://localhost:${PORT}`;
const WEBHOOK_URL = process.env.WEBHOOK_URL ?? 'http://host.docker.internal:3000/api/stripe/webhook';
const THIN_WEBHOOK_URL = process.env.THIN_WEBHOOK_URL ?? WEBHOOK_URL.replace('/webhook', '/webhook-v2');
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? 'whsec_local_only';
const VAT_BPS = 2000;   // GB standard rate, applied to goods and shipping when automatic_tax is on

let db;
function reset() {
  db = {
    accounts: new Map(), sessions: new Map(), intents: new Map(), charges: new Map(), transfers: new Map(),
    refunds: new Map(), disputes: new Map(), idem: new Map(), events: [],
    platform: { available: 0, pending: 0 },
    faults: { webhookFailures: 0, duplicateEvents: false, shuffleEvents: false, transferErrors: 0 },
    stats: { requests: 0, transfers: 0, reversals: 0, refunds: 0, delivered: 0, deliveryFailures: 0, idempotentReplays: 0 },
  };
}
reset();

const now = () => Math.floor(Date.now() / 1000);
const id = (p) => `${p}_${crypto.randomBytes(12).toString('hex')}`;
const err = (reply, status, type, message, extra = {}) => reply.code(status).send({ error: { type, message, ...extra } });

const app = Fastify({ logger: false, bodyLimit: 1_000_000 });
app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
  done(null, qs.parse(body, { depth: 10, arrayLimit: 1000 }));
});
app.addHook('onRequest', async () => { db.stats.requests++; });

// Idempotency-Key: same key + same body replays the first answer; a different body is an error, as on Stripe.
async function idempotent(req, reply, run) {
  const key = req.headers['idempotency-key'];
  if (!key) return run();
  const fp = crypto.createHash('sha256').update(req.url + JSON.stringify(req.body ?? {})).digest('hex');
  const seen = db.idem.get(key);
  if (seen) {
    if (seen.fp !== fp) return err(reply, 400, 'idempotency_error', `Keys for idempotent requests can only be used with the same parameters they were first used with.`);
    db.stats.idempotentReplays++;
    return reply.code(seen.status).header('idempotent-replayed', 'true').send(seen.body);
  }
  const body = await run();
  // Only finished answers are kept. A request that failed validation or never started (dropped connection) can be
  // sent again with the same key, as on Stripe.
  if (body !== reply && reply.statusCode < 300) db.idem.set(key, { fp, status: reply.statusCode, body });
  return body;
}

// ---------- events: signed exactly like Stripe, delivered at least once ----------
function sign(payload) {
  const t = now();
  const v1 = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${payload}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

async function deliver(url, event, attempt = 1) {
  const payload = JSON.stringify(event);
  try {
    if (db.faults.webhookFailures > 0) { db.faults.webhookFailures--; throw new Error('injected delivery failure'); }
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sign(payload) }, body: payload });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    db.stats.delivered++;
  } catch {
    db.stats.deliveryFailures++;
    if (attempt < 8) setTimeout(() => deliver(url, event, attempt + 1), Math.min(200 * 2 ** attempt, 5000));   // Stripe: up to 3 days
  }
}

function emit(type, object, extra = {}) {
  const event = { id: id('evt'), object: 'event', api_version: '2026-11-18.endive', created: now(), type, livemode: false,
    pending_webhooks: 1, request: { id: null, idempotency_key: null }, data: { object }, ...extra };
  db.events.push({ id: event.id, type, at: Date.now() });
  const delay = db.faults.shuffleEvents ? Math.random() * 400 : 0;
  setTimeout(() => deliver(WEBHOOK_URL, event), delay);
  if (db.faults.duplicateEvents) setTimeout(() => deliver(WEBHOOK_URL, event), delay + 50 + Math.random() * 300);
  return event;
}

// v2 "thin" events carry only a pointer; the app fetches the object.
function emitThin(type, related) {
  const event = { id: id('evt'), object: 'v2.core.event', type, created: new Date().toISOString(), livemode: false,
    related_object: { id: related.id, type: 'v2.core.account', url: `/v2/core/accounts/${related.id}` } };
  db.events.push({ id: event.id, type, at: Date.now() });
  setTimeout(() => deliver(THIN_WEBHOOK_URL, event), 0);
  return event;
}

// ---------- v2 accounts (sellers) ----------
function accountView(a) {
  return shape('v2.core.account', {
    id: a.id, object: 'v2.core.account', created: a.created, livemode: false, contact_email: a.contact_email,
    display_name: a.display_name, dashboard: a.dashboard, applied_configurations: ['recipient'],
    defaults: a.defaults, identity: a.identity,
    configuration: { recipient: { applied: true, capabilities: { stripe_balance: { stripe_transfers: { requested: true, status: a.transfers, status_details: [] } } } } },
    requirements: { entries: [] },   // onboarding state is read from the capability status
  });
}

app.post('/v2/core/accounts', async (req, reply) => idempotent(req, reply, async () => {
  const b = req.body ?? {};
  if (b.dashboard === 'express' && (b.defaults?.responsibilities?.fees_collector !== 'application' || b.defaults?.responsibilities?.losses_collector !== 'application')) {
    return err(reply, 400, 'invalid_request_error', 'If dashboard is express, fees_collector must be application and losses_collector must be application.');
  }
  if (b.configuration?.recipient && !b.contact_email) return err(reply, 400, 'invalid_request_error', 'contact_email is required for the recipient configuration.');
  const a = { id: id('acct'), created: new Date().toISOString(), contact_email: b.contact_email, display_name: b.display_name,
    dashboard: b.dashboard ?? 'none',
    defaults: { ...b.defaults, responsibilities: { ...b.defaults?.responsibilities, requirements_collector: b.dashboard === 'express' ? 'stripe' : 'application' } }, identity: b.identity ?? {}, transfers: 'restricted',
    balance: { available: 0, pending: 0 } };
  db.accounts.set(a.id, a);
  return accountView(a);
}));

app.get('/v2/core/accounts/:id', async (req, reply) => {
  const a = db.accounts.get(req.params.id);
  return a ? accountView(a) : err(reply, 404, 'invalid_request_error', 'No such account');
});

app.post('/v2/core/account_links', async (req, reply) => {
  const b = req.body ?? {};
  const a = db.accounts.get(b.account);
  if (!a) return err(reply, 404, 'invalid_request_error', 'No such account');
  const o = b.use_case?.account_onboarding;
  if (b.use_case?.type !== 'account_onboarding' || !o?.refresh_url) return err(reply, 400, 'invalid_request_error', 'use_case.account_onboarding.refresh_url is required');
  const token = crypto.randomBytes(16).toString('hex');
  a.link = { token, return_url: o.return_url ?? o.refresh_url, used: false };
  return shape('v2.core.account_link', { object: 'v2.core.account_link', account: a.id, created: new Date().toISOString(), expires_at: new Date(Date.now() + 300_000).toISOString(),
    url: `${PUBLIC_URL}/onboard/${a.id}?t=${token}`, use_case: { type: 'account_onboarding', account_onboarding: { ...o, configurations: ['recipient'] } }, livemode: false });
});

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
body{font-family:system-ui,sans-serif;background:#f6f9fc;margin:0;display:grid;place-items:center;min-height:100vh;color:#30313d}
.card{background:#fff;border-radius:8px;box-shadow:0 2px 12px rgba(0,0,0,.08);padding:32px;width:420px}
h1{font-size:20px;margin:0 0 4px}p{color:#6a7383;font-size:14px}.tag{display:inline-block;background:#ffde92;color:#5a3f00;font-size:12px;border-radius:4px;padding:2px 6px}
button,select,input{font:inherit;width:100%;padding:10px;border-radius:6px;border:1px solid #d5dbe1;margin-top:8px}
button{background:#635bff;color:#fff;border:0;cursor:pointer}table{width:100%;font-size:14px;border-collapse:collapse}td{padding:4px 0}td:last-child{text-align:right}
.total td{border-top:1px solid #e3e8ee;font-weight:600;padding-top:8px}</style></head><body><div class="card">${body}</div></body></html>`;

app.get('/onboard/:id', async (req, reply) => {
  const a = db.accounts.get(req.params.id);
  if (!a || a.link?.token !== req.query.t || a.link.used) return reply.code(410).type('text/html').send(page('Link expired', '<h1>This link has expired</h1><p>Return to the marketplace to get a new one.</p>'));
  return reply.type('text/html').send(page('Set up payouts', `<span class="tag">Test mode simulator</span><h1>Set up payouts for ${a.display_name}</h1>
<p>Stripe collects identity and bank details here. In the simulator one click verifies the account.</p>
<form method="post"><input name="iban" value="GB82 WEST 1234 5698 7654 32" aria-label="Bank account"><button>Agree and submit</button></form>`));
});

app.post('/onboard/:id', async (req, reply) => {
  const a = db.accounts.get(req.params.id);
  if (!a || !a.link || a.link.used) return reply.code(410).send('expired');
  a.link.used = true;
  a.transfers = 'active';
  emitThin('v2.core.account[configuration.recipient].capability_status_updated', a);
  return reply.redirect(a.link.return_url, 303);
});

// ---------- v1 Checkout ----------
function computeLines(b) {
  const tax = b.automatic_tax?.enabled === 'true' || b.automatic_tax?.enabled === true;
  return (b.line_items ?? []).map((l, i) => {
    const unit = Number(l.price_data?.unit_amount);
    const qty = Number(l.quantity ?? 1);
    const subtotal = unit * qty;
    const amount_tax = tax ? Math.round((subtotal * VAT_BPS) / 10000) : 0;
    return shape('item', { id: `li_${i}_${crypto.randomBytes(6).toString('hex')}`, object: 'item', description: l.price_data?.product_data?.name,
      amount_subtotal: subtotal, amount_tax, amount_total: subtotal + amount_tax, amount_discount: 0, currency: l.price_data?.currency, quantity: qty,
      price: shape('price', { id: id('price'), object: 'price', currency: l.price_data?.currency, unit_amount: unit, type: 'one_time', active: true, metadata: l.price_data?.product_data?.metadata ?? {} }) });
  });
}

function sessionView(s) {
  return shape('checkout.session', { id: s.id, object: 'checkout.session', mode: 'payment', status: s.status, payment_status: s.payment_status, url: s.status === 'open' ? `${PUBLIC_URL}/pay/${s.id}` : null,
    amount_subtotal: s.amount_subtotal, amount_total: s.amount_total, total_details: { amount_tax: s.amount_tax, amount_discount: 0, amount_shipping: 0 },
    currency: s.currency, client_reference_id: s.client_reference_id ?? null, metadata: s.metadata ?? {}, customer_email: s.customer_email ?? null,
    payment_intent: s.payment_intent ?? null, success_url: s.success_url, cancel_url: s.cancel_url ?? null, created: s.created, expires_at: s.expires_at,
    automatic_tax: { enabled: s.tax, liability: s.tax ? { type: 'self' } : null, status: s.tax ? 'complete' : null }, livemode: false });
}

app.post('/v1/checkout/sessions', async (req, reply) => idempotent(req, reply, async () => {
  const b = req.body ?? {};
  if (b.mode !== 'payment') return err(reply, 400, 'invalid_request_error', 'mode must be payment', { param: 'mode' });
  if (!b.success_url) return err(reply, 400, 'invalid_request_error', 'Missing required param: success_url.', { param: 'success_url' });
  if (b.automatic_tax?.enabled === 'true' && b.automatic_tax?.liability?.type !== 'self') return err(reply, 400, 'invalid_request_error', 'A marketplace collecting tax for sellers must set automatic_tax[liability][type]=self.');
  const lines = computeLines(b);
  if (!lines.length || lines.some((l) => !Number.isInteger(l.price.unit_amount) || l.price.unit_amount < 1)) return err(reply, 400, 'invalid_request_error', 'line_items need a positive integer unit_amount', { param: 'line_items' });
  const s = { id: id('cs_test'), status: 'open', payment_status: 'unpaid', lines, currency: lines[0].currency, tax: b.automatic_tax?.enabled === 'true',
    amount_subtotal: lines.reduce((n, l) => n + l.amount_subtotal, 0), amount_tax: lines.reduce((n, l) => n + l.amount_tax, 0),
    client_reference_id: b.client_reference_id, metadata: b.metadata, customer_email: b.customer_email, success_url: b.success_url, cancel_url: b.cancel_url,
    transfer_group: b.payment_intent_data?.transfer_group ?? null, created: now(), expires_at: now() + 1800 };
  s.amount_total = s.amount_subtotal + s.amount_tax;
  db.sessions.set(s.id, s);
  return sessionView(s);
}));

app.get('/v1/checkout/sessions/:id', async (req, reply) => {
  const s = db.sessions.get(req.params.id);
  return s ? sessionView(s) : err(reply, 404, 'invalid_request_error', 'No such checkout.session');
});

app.get('/v1/checkout/sessions/:id/line_items', async (req, reply) => {
  const s = db.sessions.get(req.params.id);
  if (!s) return err(reply, 404, 'invalid_request_error', 'No such checkout.session');
  return { object: 'list', data: s.lines, has_more: false, url: `/v1/checkout/sessions/${s.id}/line_items` };
});

app.post('/v1/checkout/sessions/:id/expire', async (req, reply) => {
  const s = db.sessions.get(req.params.id);
  if (!s || s.status !== 'open') return err(reply, 400, 'invalid_request_error', 'Only open sessions can be expired');
  s.status = 'expired';
  emit('checkout.session.expired', sessionView(s));
  return sessionView(s);
});

const money = (n, c) => `${(n / 100).toFixed(2)} ${String(c).toUpperCase()}`;
app.get('/pay/:id', async (req, reply) => {
  const s = db.sessions.get(req.params.id);
  if (!s || s.status !== 'open') return reply.code(410).type('text/html').send(page('Expired', '<h1>This checkout is no longer open</h1>'));
  const rows = s.lines.map((l) => `<tr><td>${l.description} x ${l.quantity}</td><td>${money(l.amount_subtotal, s.currency)}</td></tr>`).join('');
  return reply.type('text/html').send(page('Pay', `<span class="tag">Test mode simulator</span><h1>Marketplace checkout</h1><table>${rows}
<tr><td>VAT (20%, collected by the marketplace)</td><td>${money(s.amount_tax, s.currency)}</td></tr><tr class="total"><td>Total</td><td>${money(s.amount_total, s.currency)}</td></tr></table>
<form method="post"><select name="card" aria-label="Test card"><option value="4242424242424242">4242 4242 4242 4242 (succeeds)</option>
<option value="4000000000000002">4000 0000 0000 0002 (declined)</option><option value="4000000000000259">4000 0000 0000 0259 (succeeds, then disputed)</option></select>
<button>Pay ${money(s.amount_total, s.currency)}</button></form>`));
});

function pay(s, card) {
  if (card === '4000000000000002') return { declined: true };
  const pi = { id: id('pi'), object: 'payment_intent', amount: s.amount_total, amount_received: s.amount_total, currency: s.currency, status: 'succeeded',
    transfer_group: s.transfer_group, latest_charge: null, created: now(), metadata: s.metadata ?? {}, livemode: false };
  const ch = { id: id('ch'), object: 'charge', amount: s.amount_total, amount_captured: s.amount_total, amount_refunded: 0, currency: s.currency, paid: true,
    captured: true, refunded: false, disputed: false, status: 'succeeded', payment_intent: pi.id, transfer_group: s.transfer_group, created: now(),
    transferred: 0, balance_transaction: id('txn'), metadata: s.metadata ?? {}, livemode: false };
  pi.latest_charge = ch.id;
  db.intents.set(pi.id, pi);
  db.charges.set(ch.id, ch);
  db.platform.available += ch.amount;   // test mode: funds available at once
  s.status = 'complete';
  s.payment_status = 'paid';
  s.payment_intent = pi.id;
  emit('checkout.session.completed', sessionView(s));
  emit('payment_intent.succeeded', piView(pi));
  emit('charge.succeeded', chView(ch));
  if (card === '4000000000000259') setTimeout(() => openDispute(ch), 1500);
  return { pi, ch };
}

app.post('/pay/:id', async (req, reply) => {
  const s = db.sessions.get(req.params.id);
  if (!s || s.status !== 'open') return reply.code(410).send('closed');
  const r = pay(s, req.body?.card ?? '4242424242424242');
  if (r.declined) return reply.type('text/html').send(page('Declined', `<h1>Your card was declined</h1><p><a href="/pay/${s.id}">Try another card</a></p>`));
  return reply.redirect(s.success_url.replace('{CHECKOUT_SESSION_ID}', s.id), 303);
});

const piView = (pi) => shape('payment_intent', pi);
const chView = (ch) => { const { transferred, ...rest } = ch; return shape('charge', rest); };   // transferred is simulator bookkeeping
app.get('/v1/payment_intents/:id', async (req, reply) => { const pi = db.intents.get(req.params.id); return pi ? piView(pi) : err(reply, 404, 'invalid_request_error', 'No such payment_intent'); });
app.get('/v1/charges/:id', async (req, reply) => { const ch = db.charges.get(req.params.id); return ch ? chView(ch) : err(reply, 404, 'invalid_request_error', 'No such charge'); });

// ---------- transfers ----------
function transferView(t) {
  return shape('transfer', { id: t.id, object: 'transfer', amount: t.amount, amount_reversed: t.amount_reversed, currency: t.currency, destination: t.destination,
    source_transaction: t.source_transaction, transfer_group: t.transfer_group, reversed: t.amount_reversed === t.amount, created: t.created,
    metadata: t.metadata ?? {}, reversals: { object: 'list', data: t.reversals, has_more: false, url: `/v1/transfers/${t.id}/reversals` }, livemode: false });
}

app.post('/v1/transfers', async (req, reply) => idempotent(req, reply, async () => {
  if (db.faults.transferErrors > 0) { db.faults.transferErrors--; req.raw.socket.destroy(); return reply; }   // connection lost before Stripe acted
  const b = req.body ?? {};
  const amount = Number(b.amount);
  const dest = db.accounts.get(b.destination);
  if (!Number.isInteger(amount) || amount < 1) return err(reply, 400, 'invalid_request_error', 'amount must be a positive integer', { param: 'amount' });
  if (!dest) return err(reply, 400, 'invalid_request_error', 'No such destination', { param: 'destination' });
  if (dest.transfers !== 'active') return err(reply, 400, 'invalid_request_error', 'The destination account does not have the stripe_transfers capability active.', { code: 'insufficient_capabilities_for_transfer' });
  let ch;
  if (b.source_transaction) {
    ch = db.charges.get(b.source_transaction);
    if (!ch) return err(reply, 400, 'invalid_request_error', 'No such charge', { param: 'source_transaction' });
    if (ch.currency !== b.currency) return err(reply, 400, 'invalid_request_error', 'The currency of source_transaction must match the transfer currency.');
    if (ch.transferred + amount > ch.amount - ch.amount_refunded) return err(reply, 400, 'invalid_request_error', 'The transfer amount exceeds what remains of source_transaction.', { code: 'amount_too_large' });
  } else if (db.platform.available < amount) {
    return err(reply, 400, 'invalid_request_error', 'Insufficient available funds in your Stripe balance.', { code: 'balance_insufficient' });
  }
  const t = { id: id('tr'), amount, amount_reversed: 0, currency: b.currency, destination: dest.id, source_transaction: b.source_transaction ?? null,
    transfer_group: b.transfer_group ?? ch?.transfer_group ?? null, created: now(), metadata: b.metadata, reversals: [] };
  if (ch) ch.transferred += amount;
  db.platform.available -= amount;
  dest.balance.available += amount;
  db.transfers.set(t.id, t);
  db.stats.transfers++;
  emit('transfer.created', transferView(t));
  return transferView(t);
}));

app.get('/v1/transfers/:id', async (req, reply) => {
  const t = db.transfers.get(req.params.id);
  return t ? transferView(t) : err(reply, 404, 'invalid_request_error', 'No such transfer');
});

app.post('/v1/transfers/:id/reversals', async (req, reply) => idempotent(req, reply, async () => {
  const t = db.transfers.get(req.params.id);
  if (!t) return err(reply, 404, 'invalid_request_error', 'No such transfer');
  const amount = req.body?.amount ? Number(req.body.amount) : t.amount - t.amount_reversed;
  if (amount < 1 || t.amount_reversed + amount > t.amount) return err(reply, 400, 'invalid_request_error', 'Reversal exceeds the transfer amount.', { param: 'amount' });
  const dest = db.accounts.get(t.destination);
  if (dest.balance.available < amount) return err(reply, 400, 'invalid_request_error', 'The connected account has insufficient funds to cover the reversal.', { code: 'balance_insufficient' });
  const r = shape('transfer_reversal', { id: id('trr'), object: 'transfer_reversal', amount, currency: t.currency, transfer: t.id, created: now(), metadata: req.body?.metadata ?? {} });
  t.amount_reversed += amount;
  t.reversals.push(r);
  dest.balance.available -= amount;
  db.platform.available += amount;
  if (t.source_transaction) db.charges.get(t.source_transaction).transferred -= amount;
  db.stats.reversals++;
  emit('transfer.reversed', transferView(t));
  return r;
}));

// ---------- refunds ----------
app.post('/v1/refunds', async (req, reply) => idempotent(req, reply, async () => {
  const b = req.body ?? {};
  const ch = b.charge ? db.charges.get(b.charge) : [...db.charges.values()].find((c) => c.payment_intent === b.payment_intent);
  if (!ch) return err(reply, 400, 'invalid_request_error', 'No such charge or payment_intent');
  const amount = b.amount ? Number(b.amount) : ch.amount - ch.amount_refunded;
  if (amount < 1 || ch.amount_refunded + amount > ch.amount) return err(reply, 400, 'invalid_request_error', `Refund amount (${amount}) is greater than unrefunded amount on charge.`, { code: 'charge_already_refunded' });
  if (db.platform.available < amount) return err(reply, 400, 'invalid_request_error', 'Insufficient available funds in your Stripe balance.', { code: 'balance_insufficient' });
  const re = shape('refund', { id: id('re'), object: 'refund', amount, currency: ch.currency, charge: ch.id, payment_intent: ch.payment_intent, status: 'succeeded',
    reason: b.reason ?? null, created: now(), metadata: b.metadata ?? {} });
  ch.amount_refunded += amount;
  ch.refunded = ch.amount_refunded === ch.amount;
  db.platform.available -= amount;
  db.refunds.set(re.id, re);
  db.stats.refunds++;
  emit('refund.created', re);
  emit('charge.refunded', chView(ch));
  return re;
}));

// ---------- disputes ----------
function disputeView(d) {
  return shape('dispute', { id: d.id, object: 'dispute', amount: d.amount, currency: d.currency, charge: d.charge, payment_intent: d.payment_intent, reason: d.reason,
    status: d.status, created: d.created, is_charge_refundable: false, livemode: false, metadata: {} });
}

function openDispute(ch) {
  const d = { id: id('dp'), amount: ch.amount - ch.amount_refunded, currency: ch.currency, charge: ch.id, payment_intent: ch.payment_intent,
    reason: 'product_not_received', status: 'needs_response', created: now() };
  ch.disputed = true;
  db.platform.available -= d.amount + 1500;   // amount and the dispute fee leave the platform balance
  db.disputes.set(d.id, d);
  emit('charge.dispute.created', disputeView(d));
  emit('charge.dispute.funds_withdrawn', disputeView(d));
}

app.get('/v1/disputes/:id', async (req, reply) => {
  const d = db.disputes.get(req.params.id);
  return d ? disputeView(d) : err(reply, 404, 'invalid_request_error', 'No such dispute');
});

// ---------- balances ----------
app.get('/v1/balance', async (req) => {
  const acct = req.headers['stripe-account'];
  const b = acct ? db.accounts.get(acct)?.balance ?? { available: 0, pending: 0 } : db.platform;
  return shape('balance', { object: 'balance', available: [{ amount: b.available, currency: 'gbp', source_types: { card: b.available } }], pending: [{ amount: b.pending, currency: 'gbp', source_types: { card: b.pending } }], livemode: false });
});

// ---------- simulator control (tests only) ----------
app.post('/sim/reset', async () => { reset(); return { ok: true }; });
app.post('/sim/faults', async (req) => { Object.assign(db.faults, req.body ?? {}); return db.faults; });
app.post('/sim/pay', async (req, reply) => {   // pay a session without the browser (load tests)
  const s = db.sessions.get(req.body?.session);
  if (!s || s.status !== 'open') return err(reply, 400, 'invalid_request_error', 'session not open');
  const r = pay(s, req.body?.card ?? '4242424242424242');
  return r.declined ? { declined: true } : { payment_intent: r.pi.id, charge: r.ch.id };
});
app.post('/sim/onboard', async (req, reply) => {   // finish onboarding without the browser
  const a = db.accounts.get(req.body?.account);
  if (!a) return err(reply, 404, 'invalid_request_error', 'No such account');
  a.transfers = 'active';
  emitThin('v2.core.account[configuration.recipient].capability_status_updated', a);
  return accountView(a);
});
app.post('/sim/disputes/:id/close', async (req, reply) => {
  const d = db.disputes.get(req.params.id);
  if (!d) return err(reply, 404, 'invalid_request_error', 'No such dispute');
  d.status = req.body?.outcome === 'won' ? 'won' : 'lost';
  if (d.status === 'won') { db.platform.available += d.amount + 1500; emit('charge.dispute.funds_reinstated', disputeView(d)); }
  emit('charge.dispute.closed', disputeView(d));
  return disputeView(d);
});
app.get('/sim/state', async () => ({
  platform: db.platform, stats: db.stats, faults: db.faults,
  accounts: [...db.accounts.values()].map((a) => ({ id: a.id, name: a.display_name, transfers: a.transfers, balance: a.balance })),
  charges: [...db.charges.values()].map((c) => ({ id: c.id, amount: c.amount, refunded: c.amount_refunded, transferred: c.transferred, disputed: c.disputed })),
  transfers: [...db.transfers.values()].map((t) => ({ id: t.id, amount: t.amount, reversed: t.amount_reversed, destination: t.destination })),
  disputes: [...db.disputes.values()].map(disputeView),
  events: db.events.length,
}));
app.get('/health', async () => ({ ok: true }));

app.listen({ port: PORT, host: '0.0.0.0' }).then(() => console.log(`stripe-sim on ${PORT}, webhooks to ${WEBHOOK_URL}`));
