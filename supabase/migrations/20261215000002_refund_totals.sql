-- Running refund totals per pot, so partial refunds split without rounding drift (web/src/domain/refund.ts).
alter table public.seller_orders
  add column refunded_tax_cents integer not null default 0 check (refunded_tax_cents >= 0),
  add column refunded_fee_cents integer not null default 0 check (refunded_fee_cents >= 0),
  add column refunded_seller_cents integer not null default 0 check (refunded_seller_cents >= 0),
  add constraint refunds_within_total check (refunded_cents <= subtotal_cents + shipping_cents + tax_cents);
