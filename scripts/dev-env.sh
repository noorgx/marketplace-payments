#!/usr/bin/env bash
# Writes web/.env.local from the running local Supabase stack. Local-only values; never commit the result.
set -euo pipefail
cd "$(dirname "$0")/.."
eval "$(web/node_modules/.bin/supabase status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY|DB_URL)=')"
cat > web/.env.local <<ENV
DATABASE_URL=${DB_URL}
NEXT_PUBLIC_SUPABASE_URL=${API_URL}
NEXT_PUBLIC_SUPABASE_ANON_KEY=${ANON_KEY}
SUPABASE_SERVICE_ROLE_KEY=${SERVICE_ROLE_KEY}
STRIPE_SECRET_KEY=sk_test_local_only
STRIPE_WEBHOOK_SECRET=whsec_local_only
STRIPE_API_BASE=http://127.0.0.1:12111
APP_URL=http://localhost:3000
PLATFORM_FEE_BPS=1000
PAYOUT_RELEASE_DAYS=14
ENV
echo "wrote web/.env.local"
