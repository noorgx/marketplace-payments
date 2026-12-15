begin;
select plan(14);

-- Two buyers, two sellers, one admin.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000b1', 'buyer1@test.local'),
  ('00000000-0000-0000-0000-0000000000b2', 'buyer2@test.local'),
  ('00000000-0000-0000-0000-0000000000a1', 'seller1@test.local'),
  ('00000000-0000-0000-0000-0000000000a2', 'seller2@test.local'),
  ('00000000-0000-0000-0000-0000000000ad', 'admin@test.local');
insert into profiles (user_id, display_name, is_admin) values ('00000000-0000-0000-0000-0000000000ad', 'Admin', true);
insert into sellers (id, user_id, display_name, status) values
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 'Seller one', 'active'),
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a2', 'Seller two', 'active');
insert into products (id, seller_id, title, price_cents, stock) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Mug', 1500, 5),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'Bowl', 2500, 5);
insert into orders (id, buyer_id, status, total_cents) values
  ('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1', 'paid', 4000);
insert into seller_orders (id, order_id, seller_id, status) values
  ('40000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'paid'),
  ('40000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002', 'paid');
insert into order_items (order_id, seller_order_id, product_id, title, unit_cents, quantity) values
  ('30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'Mug', 1500, 1),
  ('30000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', 'Bowl', 2500, 1);

-- Ledger
select throws_ok(
  $$select post_ledger('50000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001',
    '[{"account":"buyer_payments","amount":-4000},{"account":"seller_payable","amount":3999}]', 'unbalanced')$$,
  'P0001', null, 'an unbalanced posting is refused');
select lives_ok(
  $$select post_ledger('50000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001',
    '[{"account":"buyer_payments","amount":-4000},{"account":"platform_fees","amount":400},{"account":"seller_payable","amount":3600}]', 'paid')$$,
  'a balanced posting is written');
select post_ledger('50000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001',
    '[{"account":"buyer_payments","amount":-4000},{"account":"platform_fees","amount":400},{"account":"seller_payable","amount":3600}]', 'paid');
select is((select count(*)::int from ledger_entries), 3, 'replaying the same posting writes nothing');
select is((select sum(amount_cents)::int from ledger_entries), 0, 'the ledger sums to zero');

-- Constraints
select throws_ok($$update seller_orders set status = 'lost' where id = '40000000-0000-0000-0000-000000000001'$$, '23514', null, 'unknown seller order status refused');
select throws_ok($$insert into stripe_events (id, type, payload) values ('evt_1', 'x', '{}'), ('evt_1', 'x', '{}')$$, '23505', null, 'a Stripe event id is stored once');

-- RLS as buyer 1
set local role authenticated;
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}';
select is((select count(*)::int from orders), 1, 'buyer sees their order');
select is((select count(*)::int from order_items), 2, 'buyer sees all items of their order');
select is((select count(*)::int from ledger_entries), 0, 'buyer cannot read the ledger');
select throws_ok($$insert into orders (buyer_id) values ('00000000-0000-0000-0000-0000000000b1')$$, '42501', null, 'buyer cannot write orders directly');

-- RLS as buyer 2
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}';
select is((select count(*)::int from orders), 0, 'another buyer sees nothing');

-- RLS as seller 1
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}';
select is((select count(*)::int from seller_orders), 1, 'seller sees only their part of the order');
select is((select count(*)::int from order_items), 1, 'seller sees only their items');

-- RLS as admin
set local request.jwt.claims to '{"sub":"00000000-0000-0000-0000-0000000000ad","role":"authenticated"}';
select is((select count(*)::int from ledger_entries), 3, 'admin reads the ledger');

select * from finish();
rollback;
