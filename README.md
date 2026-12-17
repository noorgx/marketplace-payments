# Multi-Vendor Marketplace Payments on Stripe Connect

Showcase project (not client work). A handmade-goods marketplace: one checkout for several makers, VAT collected by the marketplace, each maker paid only after delivery, refunds and disputes that never pay or take money twice, and a ledger that always sums to zero.

- **Checkout:** one payment across several makers, Stripe Checkout with Stripe Tax.
- **Payouts:** each maker paid only after delivery (14-day auto-release).
- **Refunds and disputes:** never pay or take money twice.
- **Ledger:** every posting sums to zero.
- **Stack:** Next.js 16, Supabase (Postgres 17, Auth, RLS, pgmq queues), Stripe Connect (Accounts v2), Stripe Checkout, Stripe Tax, shadcn/ui, Vitest, pgTAP, Playwright, k6, Terraform.

![Seller dashboard](docs/screenshots/05-seller-dashboard.png)

## Results

Measured locally against the Stripe simulator (contract-tested against Stripe's OpenAPI spec, see below).

| What | Number |
|---|---|
| Money load run | 300 orders, 30 at a time, 515 maker payouts: **0 failures**; checkout p50 196 ms, p95 472 ms (about 100 orders/s) |
| Reconciliation | payments £61,039.26, transfers £45,537.00, refunds £150.00: **ledger equal to Stripe's balances to the cent**; ledger sum 0, 0 duplicate postings |
| Webhook inbox (k6, production build) | 200 events/s for 30 s: p95 **8 ms**, 0 errors; 564 duplicate deliveries all dropped; stored = unique events |
| Event to order paid | p95 1.15 s (webhook, inbox, worker) |
| Oversell | 20 concurrent checkouts for 5 in stock: exactly 5 orders, stock 0 |
| Tests | 29 Vitest (money split, refund split, Stripe contract, 15 integration flows on real Postgres), 14 pgTAP (constraints, ledger, RLS), 5 Playwright journeys |

Integration flows: onboarding via thin events, checkout across two makers with Stripe Tax, duplicate and
out-of-order events, oversell race, expired checkout restock, payout only after delivery, auto-release after 14
days, a dropped connection on a transfer (one transfer), refund before and after payout, wrong-seller and
over-refunds refused, dispute won (hold released), dispute after payout and lost (transfer clawed back, loss
booked), bad and stale webhook signatures, poison event to the dead letter queue after 5 reads.

## What testing found

Found and fixed on the way: a refund flow that could reverse a maker's share twice after a failed call (ADR 3), an
onboarding request field Stripe's spec does not have (ADR 2), recursive RLS policies between orders and seller
orders, form buttons that never submitted (Base UI buttons default to `type="button"`), and a third-party npm
package named `cn` that the UI generator had installed in place of the usual helper (removed).

## How it works

```
Basket -> reserve stock, order + one seller order per maker (one transaction, rows locked in id order)
       -> Checkout session: transfer_group=order_<id>, automatic_tax liability=self, idempotency key checkout-<order>
Stripe webhook (v1 snapshot / v2 thin) -> verify signature (300 s) -> insert stripe_events by id + pgmq.send (one statement) -> 200
worker (after() on each webhook, Vercel Cron every minute; local: tsx worker)
  checkout.session.completed -> line items with Stripe Tax -> split per maker (fee 10% half up, VAT withheld) -> ledger posting
  maker ships -> release_after = +14 days; buyer confirms -> due now
  release -> POST /v1/transfers source_transaction=charge, key transfer-<seller order>-<attempt>
  refund -> claim row -> reversal (if paid) -> refund -> finish   (keys from the refund row)
  dispute -> hold, or reverse paid transfers; won -> release; lost -> dispute_losses
  5 failed reads -> stripe_events_dlq (admin replay)
```

Ledger accounts: buyer_payments, platform_fees, tax_payable, seller_payable, seller_transfers, refunds,
dispute_losses. Every posting is written by `post_ledger()`, which refuses one that does not sum to zero; a replayed
posting writes nothing.

## Stripe simulator and contract

`sim/` is a stateful stand-in for the slice of Stripe this app uses (stripe-mock is stateless and cannot run a
flow): v2 accounts and onboarding links, Checkout with GB VAT, transfers, reversals, refunds, disputes, balances,
idempotency keys and signed events with retries, duplicates and reordering. `contracts/stripe/` holds the matching
operations from Stripe's official OpenAPI spec (MIT); the contract test runs a full flow through stripe-node and
validates every request and response against it. Object shapes come from templates generated from the spec.

## Screenshots

Local stack, production build, after the load run and a disputed payment.

<!-- gallery:screenshots:start -->
12 screenshots from local runs (showcase, not client data).

<table>
<tr><td width="50%" valign="top"><a href="docs/screenshots/01-shop.png"><img src="docs/screenshots/01-shop.png" alt="Shop: products from active makers only"></a><br><sub>Shop: products from active makers only</sub></td><td width="50%" valign="top"><a href="docs/screenshots/02-basket.png"><img src="docs/screenshots/02-basket.png" alt="Basket: two makers, one payment"></a><br><sub>Basket: two makers, one payment</sub></td></tr>
<tr><td width="50%" valign="top"><a href="docs/screenshots/03-stripe-checkout.png"><img src="docs/screenshots/03-stripe-checkout.png" alt="Stripe Checkout (simulator): VAT added by Stripe Tax, test cards"></a><br><sub>Stripe Checkout (simulator): VAT added by Stripe Tax, test cards</sub></td><td width="50%" valign="top"><a href="docs/screenshots/04-order-paid.png"><img src="docs/screenshots/04-order-paid.png" alt="Order after payment"></a><br><sub>Order after payment</sub></td></tr>
<tr><td width="50%" valign="top"><a href="docs/screenshots/04-order.png"><img src="docs/screenshots/04-order.png" alt="Order: one block per maker, payout state, confirm delivery"></a><br><sub>Order: one block per maker, payout state, confirm delivery</sub></td><td width="50%" valign="top"><a href="docs/screenshots/05-seller-dashboard.png"><img src="docs/screenshots/05-seller-dashboard.png" alt="Seller dashboard: held, paid out, refunded; fee and payout per order"></a><br><sub>Seller dashboard: held, paid out, refunded; fee and payout per order</sub></td></tr>
<tr><td width="50%" valign="top"><a href="docs/screenshots/06-ship-dialog.png"><img src="docs/screenshots/06-ship-dialog.png" alt="Ship: tracking number starts the 14-day release clock"></a><br><sub>Ship: tracking number starts the 14-day release clock</sub></td><td width="50%" valign="top"><a href="docs/screenshots/07-refund-dialog.png"><img src="docs/screenshots/07-refund-dialog.png" alt="Refund: maker's share reversed first if already paid"></a><br><sub>Refund: maker's share reversed first if already paid</sub></td></tr>
<tr><td width="50%" valign="top"><a href="docs/screenshots/08-new-seller.png"><img src="docs/screenshots/08-new-seller.png" alt="New shop: hidden until Stripe can pay the maker"></a><br><sub>New shop: hidden until Stripe can pay the maker</sub></td><td width="50%" valign="top"><a href="docs/screenshots/09-stripe-onboarding.png"><img src="docs/screenshots/09-stripe-onboarding.png" alt="Stripe-hosted onboarding (simulator)"></a><br><sub>Stripe-hosted onboarding (simulator)</sub></td></tr>
<tr><td width="50%" valign="top"><a href="docs/screenshots/10-login.png"><img src="docs/screenshots/10-login.png" alt="Login"></a><br><sub>Login</sub></td><td width="50%" valign="top"><a href="docs/screenshots/11-admin.png"><img src="docs/screenshots/11-admin.png" alt="Admin: ledger by account, check = 0, disputes, dead letters with replay"></a><br><sub>Admin: ledger by account, check = 0, disputes, dead letters with replay</sub></td></tr>
</table>
<!-- gallery:screenshots:end -->

## Architecture

<!-- gallery:architecture:start -->
Nine draw.io diagrams; source in `docs/diagrams/architecture.drawio`. Click for full size.

<table>
<tr><td width="33%" valign="top"><a href="docs/diagrams/1-context.png"><img src="docs/diagrams/1-context.png" alt="1. System context"></a><br><sub>1. System context</sub></td><td width="33%" valign="top"><a href="docs/diagrams/2-containers.png"><img src="docs/diagrams/2-containers.png" alt="2. Containers"></a><br><sub>2. Containers</sub></td><td width="33%" valign="top"><a href="docs/diagrams/3-deployment.png"><img src="docs/diagrams/3-deployment.png" alt="3. Deployment"></a><br><sub>3. Deployment</sub></td></tr>
<tr><td width="33%" valign="top"><a href="docs/diagrams/4-data-flow.png"><img src="docs/diagrams/4-data-flow.png" alt="4. Data flow"></a><br><sub>4. Data flow</sub></td><td width="33%" valign="top"><a href="docs/diagrams/5-sequence.png"><img src="docs/diagrams/5-sequence.png" alt="5. Sequence"></a><br><sub>5. Sequence</sub></td><td width="33%" valign="top"><a href="docs/diagrams/6-use-cases.png"><img src="docs/diagrams/6-use-cases.png" alt="6. Use cases"></a><br><sub>6. Use cases</sub></td></tr>
<tr><td width="33%" valign="top"><a href="docs/diagrams/7-modules.png"><img src="docs/diagrams/7-modules.png" alt="7. Modules"></a><br><sub>7. Modules</sub></td><td width="33%" valign="top"><a href="docs/diagrams/8-data-model.png"><img src="docs/diagrams/8-data-model.png" alt="8. ERD"></a><br><sub>8. ERD</sub></td><td width="33%" valign="top"><a href="docs/diagrams/9-state-machines.png"><img src="docs/diagrams/9-state-machines.png" alt="9. State machines"></a><br><sub>9. State machines</sub></td></tr>
</table>
<!-- gallery:architecture:end -->

## Run it

```bash
cd web && npm ci && cd ../sim && npm ci && cd ..
web/node_modules/.bin/supabase start -x studio,logflare,vector,imgproxy,supavisor
web/node_modules/.bin/supabase test db                    # pgTAP
bash scripts/dev-env.sh                                   # web/.env.local from supabase status
(cd sim && WEBHOOK_URL=http://127.0.0.1:3000/api/stripe/webhook node server.mjs) &
cd web
npx tsx --env-file=.env.local src/server/worker.ts &
npx next build && npx next start -p 3000 &
npx tsx --env-file=.env.local scripts/seed-demo.ts        # makers, products, buyer, admin (local test passwords in the script)
npx vitest run                                            # unit, contract, integration (resets the local database)
npx playwright test                                       # journeys
npx tsx --env-file=.env.local scripts/load-money.ts 300 30
docker run --rm -i -e TARGET=http://host.docker.internal:3000 grafana/k6:1.4.2 run - < ../loadtest/webhooks.js
```

Real Stripe (test mode): remove `STRIPE_API_BASE`, set test keys, and forward events with
`stripe listen --forward-to localhost:3000/api/stripe/webhook` (and `--forward-thin-to .../webhook-v2`).

## Cloud version

Terraform for the Supabase project, the Vercel project and env (validates in CI, not applied).

Live accounts (todo, needs the owner):

| Needs | Change |
|---|---|
| Stripe account with Connect enabled (test mode first), Stripe Tax registration (GB) | `STRIPE_SECRET_KEY`, two webhook endpoints (snapshot and thin), `STRIPE_WEBHOOK_SECRET` |
| Supabase project | `terraform apply` or dashboard; `supabase db push` |
| Vercel project (Pro for per-minute cron) | `terraform apply`, `CRON_SECRET` |

Cost (estimate):

| Item | Monthly |
|---|---|
| Supabase Pro (Postgres, Auth, queues, daily backups) | ~$25 |
| Vercel Pro (one member, per-minute cron) | ~$20 |
| **Infrastructure** | **~$45** |
| Stripe card, Connect payout and Stripe Tax fees | per transaction, from Stripe's current price list |

## Decisions

<!-- gallery:decisions:start -->
- [1. Separate charges and transfers, held until delivery](docs/adr/0001-separate-charges-and-transfers.md)
- [2. Sellers on Accounts v2 with the recipient configuration and the Express dashboard](docs/adr/0002-accounts-v2-recipient.md)
- [3. Refunds: claim the row, then call Stripe, then finish](docs/adr/0003-refunds-claim-then-call.md)
- [4. Disputes: hold unpaid payouts, claw back paid ones](docs/adr/0004-disputes-hold-or-claw-back.md)
- [5. Webhook inbox on Postgres with pgmq; worker runs after each webhook and on a cron](docs/adr/0005-inbox-on-pgmq.md)
<!-- gallery:decisions:end -->

## Limits

- Not deployed: Terraform (Supabase project, Vercel project and env) validates in CI; applying it costs money.
- The simulator applies a flat 20% GB VAT; real Stripe Tax decides per product code and address.
- A refund after the maker has withdrawn their balance is refused with a message; covering it from the platform is
  a manual decision.
- Integration tests share the local Supabase database and reset it.
