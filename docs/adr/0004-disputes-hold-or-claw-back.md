# 4. Disputes: hold unpaid payouts, claw back paid ones

Date: 2026-12-15. Status: accepted.

## Context
Under separate charges and transfers a dispute debits the platform balance (amount and the 15.00 fee).

## Decision
On `charge.dispute.created`: every seller order in the payment gets `hold_reason`; makers already paid have the rest
of their transfer reversed (seller terms make makers liable for disputes on their goods) and `payout_attempt` moves
on, so a later payout uses a new idempotency key. The fee is booked as a dispute loss at once.
On `charge.dispute.closed`: won clears the holds (the normal release pays out again) and returns the fee; lost books
the remaining amount as `dispute_losses`, split into tax, fee and maker share like a refund.

## Consequences
Integration tests cover won-before-payout and lost-after-payout; the ledger sums to zero in both.
