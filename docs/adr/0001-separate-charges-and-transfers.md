# 1. Separate charges and transfers, held until delivery

Date: 2026-12-15. Status: accepted.

## Context
One basket holds goods from several makers. Makers must not be paid until the buyer has the goods, and the
marketplace collects VAT as merchant of record (Stripe Tax liability = self).

## Options
1. **Separate charges and transfers**: the platform takes one payment; later, one transfer per maker with
   `source_transaction` set to the charge.
2. **Destination charges**: one charge per maker, paid out at once (`transfer_data[destination]`).
3. **Direct charges** on each maker's account.

## Decision
Option 1. It is the only charge type that takes one payment for several makers and lets the platform choose when
each maker is paid. Destination charges pay at checkout, so "hold until delivery" is impossible; direct charges need
one payment per maker and are not supported with platform tax liability (Stripe Tax for marketplaces).

## Consequences
- The platform owns refunds and disputes: refunds never touch transfers, so the maker's share is reversed first
  (ADR 3); disputes debit the platform, so payouts are held or clawed back (ADR 4).
- Load run: 300 orders, 515 maker payouts, payments, transfers and refunds equal to the cent against Stripe's
  balances (simulator), ledger sum 0.
