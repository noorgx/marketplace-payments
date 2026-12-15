import { thinWebhook } from '@/server/webhook';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const r = await thinWebhook(await req.text(), req.headers.get('stripe-signature'));
  return new Response(r.body, { status: r.status });
}
