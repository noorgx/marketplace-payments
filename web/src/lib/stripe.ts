import Stripe from 'stripe';
import { env } from './env';

let client: Stripe | undefined;

/** One Stripe client. With STRIPE_API_BASE set (local and CI) it talks to the simulator; otherwise to Stripe. */
export function stripe(): Stripe {
  if (client) return client;
  const e = env();
  const base = e.STRIPE_API_BASE ? new URL(e.STRIPE_API_BASE) : undefined;
  client = new Stripe(e.STRIPE_SECRET_KEY, {
    maxNetworkRetries: 2,          // the SDK reuses the idempotency key on its own retries
    timeout: 20_000,
    ...(base ? { host: base.hostname, port: Number(base.port), protocol: base.protocol.replace(':', '') as 'http' | 'https' } : {}),
  });
  return client;
}
