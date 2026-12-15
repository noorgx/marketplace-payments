-- A payout clawed back by a dispute and sent again after the dispute is won needs a new idempotency key.
alter table public.seller_orders add column payout_attempt integer not null default 0;

-- A refund is claimed in its own transaction before Stripe is called, so a retry reuses the same row and keys.
alter table public.refunds
  add column tax_cents integer not null default 0,
  add column fee_cents integer not null default 0,
  add column seller_cents integer not null default 0,
  add column reverse_transfer_id text,          -- the transfer to take the seller's share from, if they were paid already
  add column error text,
  add column updated_at timestamptz not null default now();
create index refunds_pending on public.refunds (created_at) where status = 'pending';
