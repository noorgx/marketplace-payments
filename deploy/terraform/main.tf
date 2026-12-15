# Supabase: Postgres 17 (pgmq queues, RLS), Auth. Migrations are applied by `supabase db push` in the release job.
resource "supabase_project" "marketplace" {
  organization_id   = var.supabase_org_id
  name              = "marketplace-payments"
  database_password = var.database_password
  region            = var.region
  lifecycle { ignore_changes = [database_password] }
}

# Vercel: the Next.js app, webhook routes and the per-minute worker cron (vercel.json).
resource "vercel_project" "web" {
  name           = "marketplace-payments"
  framework      = "nextjs"
  root_directory = "web"
  git_repository = { type = "github", repo = var.github_repo, production_branch = "main" }
}

locals {
  # Supavisor transaction pooler: short-lived serverless connections. prepare: false is already set in src/lib/db.ts.
  database_url = "postgresql://postgres.${supabase_project.marketplace.id}:${var.database_password}@aws-0-${var.region}.pooler.supabase.com:6543/postgres"
  env = {
    DATABASE_URL                  = { value = local.database_url, sensitive = true }
    NEXT_PUBLIC_SUPABASE_URL      = { value = "https://${supabase_project.marketplace.id}.supabase.co", sensitive = false }
    NEXT_PUBLIC_SUPABASE_ANON_KEY = { value = var.supabase_anon_key, sensitive = false }
    STRIPE_SECRET_KEY             = { value = var.stripe_secret_key, sensitive = true }
    STRIPE_WEBHOOK_SECRET         = { value = var.stripe_webhook_secret, sensitive = true }
    CRON_SECRET                   = { value = var.cron_secret, sensitive = true }
    APP_URL                       = { value = var.app_url, sensitive = false }
    PLATFORM_FEE_BPS              = { value = "1000", sensitive = false }
    PAYOUT_RELEASE_DAYS           = { value = "14", sensitive = false }
  }
}

resource "vercel_project_environment_variable" "env" {
  for_each   = local.env
  project_id = vercel_project.web.id
  key        = each.key
  value      = each.value.value
  sensitive  = each.value.sensitive
  target     = ["production", "preview"]
}

output "webhook_urls" {
  value = {
    snapshot = "${var.app_url}/api/stripe/webhook"    # v1 events: checkout, refunds, disputes
    thin     = "${var.app_url}/api/stripe/webhook-v2" # v2 events: account capability changes
  }
}
