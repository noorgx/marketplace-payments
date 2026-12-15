# 2. Sellers on Accounts v2 with the recipient configuration and the Express dashboard

Date: 2026-12-15. Status: accepted.

## Context
Stripe's Connect docs now direct new platforms to Accounts v2. Makers only receive transfers; they never take
payments themselves.

## Decision
`POST /v2/core/accounts` with `dashboard: express`, `configuration.recipient` (the `stripe_balance.stripe_transfers`
capability that indirect charges need), and `defaults.responsibilities` fees and losses collected by the
application (required with the Express dashboard). Onboarding by `POST /v2/core/account_links` (Stripe-hosted).
Readiness is read from the capability status after the thin event
`v2.core.account[configuration.recipient].capability_status_updated`, and again when the maker returns.

## Rejected
- v1 `type=express` accounts: legacy for new platforms.
- The `merchant` configuration: not needed, and more for makers to fill in.

## Consequences
The contract test against Stripe's OpenAPI spec showed `use_case.account_onboarding.configurations` is not a
request field (only in the response). It was removed before any real call would have failed.
