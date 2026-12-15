terraform {
  required_version = ">= 1.10"
  required_providers {
    supabase = { source = "supabase/supabase", version = "~> 1.5" }
    vercel   = { source = "vercel/vercel", version = "~> 3.0" }
  }
}

provider "supabase" {} # SUPABASE_ACCESS_TOKEN
provider "vercel" {}   # VERCEL_API_TOKEN
