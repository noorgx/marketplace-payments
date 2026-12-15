import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { stripe } from '@/lib/stripe';

/**
 * Sellers get a Stripe connected account (Accounts v2) with the Express dashboard. The platform charges buyers and
 * transfers to sellers, so a seller needs only the recipient configuration (stripe_transfers). With the Express
 * dashboard Stripe requires the platform to collect fees and cover losses.
 */
export async function becomeSeller(user: { id: string; email: string }, displayName: string): Promise<string> {
  const name = displayName.trim();
  if (name.length < 2 || name.length > 60) throw new Error('Shop name must be 2 to 60 characters.');
  const [seller] = await db()<{ id: string; stripe_account_id: string | null }[]>`
    insert into sellers (user_id, display_name) values (${user.id}, ${name})
    on conflict (user_id) do update set display_name = excluded.display_name returning id, stripe_account_id`;
  if (seller.stripe_account_id) return seller.id;

  const account = await stripe().v2.core.accounts.create({
    contact_email: user.email,
    display_name: name,
    dashboard: 'express',
    identity: { country: 'GB' },
    defaults: { currency: 'gbp', responsibilities: { fees_collector: 'application', losses_collector: 'application' } },
    configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
    metadata: { seller_id: seller.id },
  }, { idempotencyKey: `account-${seller.id}` });
  await db()`update sellers set stripe_account_id = ${account.id} where id = ${seller.id} and stripe_account_id is null`;
  return seller.id;
}

/** A one-time Stripe-hosted onboarding link; the seller comes back to /seller. */
export async function onboardingUrl(sellerId: string): Promise<string> {
  const [s] = await db()<{ stripe_account_id: string | null }[]>`select stripe_account_id from sellers where id = ${sellerId}`;
  if (!s?.stripe_account_id) throw new Error('Create the shop first.');
  const e = env();
  const link = await stripe().v2.core.accountLinks.create({
    account: s.stripe_account_id,
    use_case: { type: 'account_onboarding', account_onboarding: { return_url: `${e.APP_URL}/seller?onboarded=1`, refresh_url: `${e.APP_URL}/seller/onboard` } },
  });
  return link.url;
}

/** Reads the account from Stripe and stores whether it can receive transfers. Called from thin events and on return. */
export async function syncSellerAccount(accountId: string): Promise<string> {
  const account = await stripe().v2.core.accounts.retrieve(accountId, { include: ['configuration.recipient', 'requirements'] });
  const status = account.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status;
  const mapped = status === 'active' ? 'active' : status === 'restricted' || status === 'pending' ? 'pending' : 'restricted';
  await db()`update sellers set status = ${mapped} where stripe_account_id = ${accountId}`;
  return mapped;
}
