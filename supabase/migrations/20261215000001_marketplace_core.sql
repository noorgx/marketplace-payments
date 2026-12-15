-- Marketplace core: sellers, catalog, orders split per seller, payouts held until delivery, a balanced ledger,
-- and Stripe events stored once. Money is integer cents everywhere.

create extension if not exists pgmq;

create table public.profiles (
  user_id uuid primary key references auth.users on delete cascade,
  display_name text not null,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.sellers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users on delete cascade,
  display_name text not null,
  stripe_account_id text unique,
  -- pending: no account yet or onboarding unfinished; active: Stripe can transfer to it; restricted: Stripe paused it
  status text not null default 'pending' check (status in ('pending', 'active', 'restricted')),
  created_at timestamptz not null default now()
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.sellers on delete cascade,
  title text not null,
  description text not null default '',
  image_url text,
  price_cents integer not null check (price_cents > 0),
  shipping_cents integer not null default 0 check (shipping_cents >= 0),
  currency char(3) not null default 'gbp',
  tax_code text not null default 'txcd_99999999',   -- Stripe Tax product code (general tangible goods)
  stock integer not null check (stock >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index products_seller on public.products (seller_id);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  buyer_id uuid not null references auth.users,
  status text not null default 'pending_payment'
    check (status in ('pending_payment', 'paid', 'expired', 'refunded', 'partially_refunded')),
  currency char(3) not null default 'gbp',
  total_cents integer not null default 0 check (total_cents >= 0),
  tax_cents integer not null default 0 check (tax_cents >= 0),
  checkout_session_id text unique,
  payment_intent_id text unique,
  charge_id text unique,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
create index orders_buyer on public.orders (buyer_id, created_at desc);

-- One per seller in an order: the unit that ships, gets paid out, refunded or disputed.
create table public.seller_orders (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders on delete cascade,
  seller_id uuid not null references public.sellers,
  status text not null default 'pending_payment'
    check (status in ('pending_payment', 'paid', 'shipped', 'delivered', 'paid_out', 'refunded', 'disputed', 'expired')),
  subtotal_cents integer not null default 0,
  shipping_cents integer not null default 0,
  tax_cents integer not null default 0,
  fee_cents integer not null default 0,
  payout_cents integer not null default 0,
  refunded_cents integer not null default 0 check (refunded_cents >= 0),
  tracking_number text,
  shipped_at timestamptz,
  delivered_at timestamptz,
  release_after timestamptz,          -- payout goes out at delivery, or at this time if the buyer never confirms
  transfer_id text unique,             -- one Stripe transfer per seller order, ever
  hold_reason text,                    -- set while a dispute freezes the payout
  unique (order_id, seller_id)
);
create index seller_orders_seller on public.seller_orders (seller_id, status);
create index seller_orders_release on public.seller_orders (release_after) where status in ('shipped', 'delivered') and transfer_id is null;

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders on delete cascade,
  seller_order_id uuid not null references public.seller_orders on delete cascade,
  product_id uuid not null references public.products,
  title text not null,
  unit_cents integer not null check (unit_cents > 0),
  quantity integer not null check (quantity > 0),
  tax_cents integer not null default 0
);
create index order_items_order on public.order_items (order_id);

create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  seller_order_id uuid not null references public.seller_orders,
  amount_cents integer not null check (amount_cents > 0),
  reason text not null,
  stripe_refund_id text unique,
  reversal_id text unique,             -- transfer reversal when the seller had already been paid
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  created_at timestamptz not null default now()
);

create table public.disputes (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders,
  stripe_dispute_id text not null unique,
  amount_cents integer not null,
  reason text,
  status text not null,
  reversal_ids text[] not null default '{}',
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

-- Double entry: every posting is a set of rows that sums to zero (enforced by post_ledger).
create table public.ledger_entries (
  id bigint generated always as identity primary key,
  posting_id uuid not null,
  order_id uuid not null references public.orders,
  seller_order_id uuid references public.seller_orders,
  account text not null check (account in ('buyer_payments', 'platform_fees', 'tax_payable', 'seller_payable',
                                           'seller_transfers', 'refunds', 'dispute_losses')),
  amount_cents bigint not null,
  memo text not null,
  created_at timestamptz not null default now()
);
create index ledger_order on public.ledger_entries (order_id);
create unique index ledger_posting_account on public.ledger_entries (posting_id, account, coalesce(seller_order_id, '00000000-0000-0000-0000-000000000000'));

create or replace function public.post_ledger(p_posting_id uuid, p_order_id uuid, p_rows jsonb, p_memo text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if (select coalesce(sum((r->>'amount')::bigint), 0) from jsonb_array_elements(p_rows) r) <> 0 then
    raise exception 'unbalanced posting %: %', p_posting_id, p_rows;
  end if;
  insert into ledger_entries (posting_id, order_id, seller_order_id, account, amount_cents, memo)
  select p_posting_id, p_order_id, nullif(r->>'seller_order_id', '')::uuid, r->>'account', (r->>'amount')::bigint, p_memo
  from jsonb_array_elements(p_rows) r
  on conflict do nothing;    -- the same posting replayed by a retried job writes nothing
end $$;
revoke all on function public.post_ledger from public, anon, authenticated;

-- Every Stripe event, stored once by its id before any work is done.
create table public.stripe_events (
  id text primary key,
  type text not null,
  account text,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  attempts integer not null default 0,
  last_error text
);
create index stripe_events_unprocessed on public.stripe_events (received_at) where processed_at is null;

select pgmq.create('stripe_events');
select pgmq.create('stripe_events_dlq');

-- RLS: buyers see their orders, sellers their seller orders and products, everyone the active catalog.
alter table public.profiles enable row level security;
alter table public.sellers enable row level security;
alter table public.products enable row level security;
alter table public.orders enable row level security;
alter table public.seller_orders enable row level security;
alter table public.order_items enable row level security;
alter table public.refunds enable row level security;
alter table public.disputes enable row level security;
alter table public.ledger_entries enable row level security;
alter table public.stripe_events enable row level security;

create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from profiles where user_id = auth.uid()), false)
$$;

create or replace function public.my_seller_id() returns uuid language sql stable security definer set search_path = public as $$
  select id from sellers where user_id = auth.uid()
$$;

create policy own_profile on public.profiles for select using (user_id = auth.uid() or public.is_admin());
create policy sellers_public on public.sellers for select using (true);
create policy catalog on public.products for select using (active or seller_id = public.my_seller_id() or public.is_admin());
create policy seller_products on public.products for all using (seller_id = public.my_seller_id()) with check (seller_id = public.my_seller_id());
-- Membership checks run as definer: policies on orders and seller_orders would otherwise query each other forever.
create or replace function public.is_order_buyer(p_order uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from orders where id = p_order and buyer_id = auth.uid())
$$;
create or replace function public.is_order_seller(p_order uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from seller_orders where order_id = p_order and seller_id = public.my_seller_id())
$$;

create policy buyer_orders on public.orders for select
  using (buyer_id = auth.uid() or public.is_admin() or public.is_order_seller(id));
create policy seller_order_rows on public.seller_orders for select
  using (seller_id = public.my_seller_id() or public.is_admin() or public.is_order_buyer(order_id));
create policy item_rows on public.order_items for select
  using (public.is_admin() or public.is_order_buyer(order_id)
         or exists (select 1 from seller_orders so where so.id = order_items.seller_order_id and so.seller_id = public.my_seller_id()));
create policy refund_rows on public.refunds for select using (public.is_admin()
  or exists (select 1 from seller_orders so where so.id = refunds.seller_order_id
             and (so.seller_id = public.my_seller_id() or public.is_order_buyer(so.order_id))));
create policy dispute_rows on public.disputes for select using (public.is_admin());
create policy ledger_rows on public.ledger_entries for select using (public.is_admin());
create policy event_rows on public.stripe_events for select using (public.is_admin());
-- No insert/update policies on money tables: only the server (service role) writes them.
