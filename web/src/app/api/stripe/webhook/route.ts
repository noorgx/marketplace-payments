import { snapshotWebhook } from '@/server/webhook';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const r = await snapshotWebhook(await req.text(), req.headers.get('stripe-signature'));
  return new Response(r.body, { status: r.status });
}
