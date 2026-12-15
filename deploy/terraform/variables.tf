variable "supabase_org_id" {
  type = string
}

variable "database_password" {
  type      = string
  sensitive = true
}

variable "region" {
  type    = string
  default = "eu-west-2"
}

variable "github_repo" {
  description = "owner/name of the repository Vercel builds from"
  type        = string
  default     = "noorgx/marketplace-payments"
}

variable "app_url" {
  type = string
}

# Set from the secret store, never committed.
variable "stripe_secret_key" {
  type      = string
  sensitive = true
}

variable "stripe_webhook_secret" {
  type      = string
  sensitive = true
}

variable "supabase_anon_key" {
  type      = string
  sensitive = true
}

variable "cron_secret" {
  type      = string
  sensitive = true
}
