# 3. Refunds: claim the row, then call Stripe, then finish

Date: 2026-12-15. Status: accepted.

## Context
A refund after payout is two Stripe calls (transfer reversal, then refund). The first version did both inside one
database transaction: if the refund call failed after the reversal succeeded, the rollback deleted the refund row,
and a retry would get a new row id, new idempotency keys, and reverse the maker's share twice.

## Decision
1. Claim: lock the seller order, compute the split on running totals (`refund.ts`), insert the refund row
   (pending) and reserve the totals; commit.
2. Stripe: reversal (key `reversal-{refund id}`, id saved at once), refund (key `refund-{refund id}`).
3. Finish: status, order states, ledger posting. A final refusal gives the reservation back; an outage leaves the
   row pending and the worker resumes it with the same keys.

## Consequences
- Partial refunds never drift by a cent: running totals make the last refund land exactly on the order's tax, fee
  and payout (unit test with four partial refunds).
- A reversal the maker cannot cover (money already withdrawn) is refused with a clear message, not hidden.
