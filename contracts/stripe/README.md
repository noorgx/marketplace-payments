# Stripe API contract (subset)

The operations this marketplace calls, with every schema they reference, copied from Stripe's official OpenAPI
spec: https://github.com/stripe/openapi (MIT License, Copyright (c) Stripe), file `latest/openapi.spec3.sdk.json`,
commit `674957dd91796d137b6ec8feb2bd1a34ff539c44`, API version 2026-12-16.endive.

Regenerate: `node scripts/extract-stripe-contract.mjs <spec.json> <commit>`.
Used by `web/tests/contract`: simulator responses and the app's request bodies are validated against it.
