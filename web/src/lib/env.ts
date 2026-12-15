import { z } from 'zod';

/** Server configuration, read once. A missing value fails at start, not in the middle of a payment. */
const schema = z.object({
  DATABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20),
  STRIPE_SECRET_KEY: z.string().startsWith('sk_'),
  STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_'),
  STRIPE_API_BASE: z.string().url().optional(),          // set only for the local simulator
  APP_URL: z.string().url().default('http://localhost:3000'),
  PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(5000).default(1000),
  PAYOUT_RELEASE_DAYS: z.coerce.number().min(0).default(14),
});

export type Env = z.infer<typeof schema>;
let cached: Env | undefined;
export function env(): Env {
  return (cached ??= schema.parse(process.env));
}
