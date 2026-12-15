/**
 * Queue worker: `npx tsx src/server/worker.ts`. Reads Stripe events from pgmq (Supabase Queues) with a 30 s
 * visibility timeout, runs them, and deletes each one only after it succeeds. A failure is retried with backoff
 * (2, 4, 8, 16 s); after 5 reads the message moves to stripe_events_dlq. It also releases payouts that came due
 * and resumes refunds an outage left pending.
 */
import { db } from '@/lib/db';
import { handle } from './events';
import { releaseDue } from './payouts';
import { resumePendingRefunds } from './refunds';

const MAX_READS = 5;
type Msg = { msg_id: number; read_ct: number; message: { id: string } };

export async function drainOnce(batch = 10): Promise<number> {
  const sql = db();
  const msgs = await sql<Msg[]>`select msg_id, read_ct, message from pgmq.read('stripe_events', 30, ${batch})`;
  await Promise.all(msgs.map(async (m) => {
    try {
      await handle(m.message.id);
      await sql`select pgmq.delete('stripe_events', ${m.msg_id}::bigint)`;
    } catch (e) {
      const error = (e as Error).message.slice(0, 500);
      await sql`update stripe_events set attempts = attempts + 1, last_error = ${error} where id = ${m.message.id}`;
      if (m.read_ct >= MAX_READS) {
        await sql`select pgmq.send('stripe_events_dlq', ${sql.json({ ...m.message, error } as never)}::jsonb)`;
        await sql`select pgmq.delete('stripe_events', ${m.msg_id}::bigint)`;
        console.error(`[worker] ${m.message.id} dead-lettered after ${m.read_ct} reads: ${error}`);
      } else {
        await sql`select pgmq.set_vt('stripe_events', ${m.msg_id}::bigint, ${2 ** m.read_ct})`;
      }
    }
  }));
  return msgs.length;
}

/** Puts a dead letter back on the main queue (admin action after a fix). */
export async function replayDeadLetter(msgId: number): Promise<void> {
  const sql = db();
  await sql.begin(async (tx) => {
    const [m] = await tx<{ message: { id: string } }[]>`select message from pgmq.q_stripe_events_dlq where msg_id = ${msgId} for update`;
    if (!m) throw new Error('No such dead letter');
    await tx`select pgmq.send('stripe_events', ${tx.json({ id: m.message.id } as never)}::jsonb)`;
    await tx`select pgmq.delete('stripe_events_dlq', ${msgId}::bigint)`;
  });
}

async function main() {
  let lastSweep = 0;
  let stop = false;
  process.on('SIGTERM', () => { stop = true; });
  process.on('SIGINT', () => { stop = true; });
  console.log('[worker] started');
  while (!stop) {
    const n = await drainOnce().catch((e) => { console.error('[worker] drain failed', e); return 0; });
    if (Date.now() - lastSweep > 5000) {
      lastSweep = Date.now();
      await releaseDue().catch((e) => console.error('[worker] payout sweep failed', e));
      await resumePendingRefunds().catch((e) => console.error('[worker] refund sweep failed', e));
    }
    if (n === 0) await new Promise((r) => setTimeout(r, 300));
  }
  await db().end();
}

if (process.argv[1]?.endsWith('worker.ts')) void main();
