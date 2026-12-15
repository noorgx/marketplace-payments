import { drainOnce } from '@/server/worker';
import { releaseDue } from '@/server/payouts';
import { resumePendingRefunds } from '@/server/refunds';

/**
 * Production worker tick (Vercel Cron, every minute): drains the queue for up to 50 s, releases payouts that came due
 * and resumes refunds an outage left pending. Webhooks also drain right after answering, so this is the safety net.
 */
export async function GET(req: Request) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}` || !process.env.CRON_SECRET) return new Response('unauthorized', { status: 401 });
  const end = Date.now() + 50_000;
  let events = 0;
  while (Date.now() < end) {
    const n = await drainOnce(20);
    events += n;
    if (n === 0) break;
  }
  const payouts = await releaseDue();
  const refunds = await resumePendingRefunds();
  return Response.json({ events, payouts, refunds });
}
