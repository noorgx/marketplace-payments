# 5. Webhook inbox on Postgres with pgmq; worker runs after each webhook and on a cron

Date: 2026-12-15. Status: accepted.

## Context
Stripe delivers events at least once, possibly out of order. Handlers call Stripe and write money rows, so they must
run once in effect, with retries and somewhere for poison events to go.

## Options
1. **Postgres inbox + pgmq (Supabase Queues)**: insert the event by id and `pgmq.send` in one statement.
2. **Redis/BullMQ**: another service to run and back up; the enqueue is not atomic with the insert.
3. **Process inline in the webhook**: slow answers and Stripe retries on any error.

## Decision
Option 1. One SQL statement stores the event (primary key = Stripe event id) and queues it, so a duplicate stores
nothing and queues nothing. The worker reads with a 30 s visibility timeout, deletes only after success, backs off
2, 4, 8, 16 s, and after 5 reads moves the message to `stripe_events_dlq` (replay button in the admin page).
In production there is no extra host: each webhook drains the queue with Next's `after()`, and Vercel Cron calls
`/api/cron/worker` every minute for retries, payouts that came due and refunds left pending.

## Consequences
- k6 against the production build: 200 events/s for 30 s, p95 8 ms, 0 errors; 564 duplicate deliveries all
  dropped; stored events equal the unique events sent.
- Event to order paid: p95 1.15 s in the 300-order run.
