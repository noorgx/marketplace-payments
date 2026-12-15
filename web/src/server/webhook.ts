import { env } from '@/lib/env';
import { stripe } from '@/lib/stripe';
import { receive } from './events';

export type WebhookResult = { status: number; body: string };

/** Snapshot events (v1): verify the signature on the raw body, store once, queue. Answer fast; the worker does the work. */
export async function snapshotWebhook(raw: string, signature: string | null): Promise<WebhookResult> {
  if (!signature) return { status: 400, body: 'missing Stripe-Signature' };
  let event;
  try {
    event = stripe().webhooks.constructEvent(raw, signature, env().STRIPE_WEBHOOK_SECRET);   // 300 s tolerance
  } catch {
    return { status: 400, body: 'bad signature' };
  }
  const queued = await receive({ id: event.id, type: event.type, account: event.account }, event);
  return { status: 200, body: queued ? 'queued' : 'duplicate' };
}

/** Thin events (v2, e.g. account capability changes): same signature scheme; only a pointer to the object. */
export async function thinWebhook(raw: string, signature: string | null): Promise<WebhookResult> {
  if (!signature) return { status: 400, body: 'missing Stripe-Signature' };
  let note;
  try {
    note = stripe().parseEventNotification(raw, signature, env().STRIPE_WEBHOOK_SECRET);
  } catch {
    return { status: 400, body: 'bad signature' };
  }
  const queued = await receive({ id: note.id, type: note.type }, JSON.parse(raw));
  return { status: 200, body: queued ? 'queued' : 'duplicate' };
}
