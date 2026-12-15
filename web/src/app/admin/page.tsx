import { connection } from 'next/server';
import { notFound } from 'next/navigation';
import { db } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { gbp, label, when } from '@/lib/format';
import { requireAdmin } from './actions';
import { ReplayButton } from './replay-button';


export default async function AdminPage() {
  await connection();   // per-request data
  if (!(await requireAdmin())) notFound();
  const sql = db();
  const accounts = await sql<{ account: string; total: number }[]>`select account, sum(amount_cents)::int as total from ledger_entries group by account order by account`;
  const [{ orders, gmv }] = await sql<{ orders: number; gmv: number }[]>`select count(*)::int as orders, coalesce(sum(total_cents), 0)::int as gmv from orders where status <> 'pending_payment' and status <> 'expired'`;
  const events = await sql<{ id: string; type: string; received_at: Date; processed_at: Date | null; attempts: number; last_error: string | null }[]>`
    select id, type, received_at, processed_at, attempts, last_error from stripe_events order by received_at desc limit 15`;
  const dlq = await sql<{ msg_id: number; message: { id: string; error?: string }; enqueued_at: Date }[]>`select msg_id, message, enqueued_at from pgmq.q_stripe_events_dlq order by msg_id desc limit 20`;
  const disputes = await sql<{ stripe_dispute_id: string; amount_cents: number; reason: string; status: string; created_at: Date }[]>`select stripe_dispute_id, amount_cents, reason, status, created_at from disputes order by created_at desc limit 10`;
  const [{ transfers }] = await sql<{ transfers: number }[]>`select coalesce(sum(amount_cents), 0)::int as transfers from ledger_entries where account = 'seller_transfers'`;
  const balance = await stripe().balance.retrieve().catch(() => null);
  const total = accounts.reduce((n, a) => n + a.total, 0);

  return (
    <div className="grid gap-6">
      <div><h1 className="text-2xl font-semibold tracking-tight">Platform</h1><p className="text-sm text-muted-foreground">Ledger, Stripe events and the dead letter queue.</p></div>
      <div className="grid gap-4 sm:grid-cols-4">
        <Card><CardHeader><CardDescription>Orders paid</CardDescription><CardTitle className="text-2xl">{orders}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Gross sales</CardDescription><CardTitle className="text-2xl">{gbp(gmv)}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Stripe platform balance</CardDescription><CardTitle className="text-2xl">{balance ? gbp(balance.available[0]?.amount ?? 0) : 'n/a'}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Ledger check (must be 0)</CardDescription><CardTitle className={`text-2xl ${total === 0 ? 'text-emerald-700' : 'text-destructive'}`}>{gbp(total)}</CardTitle></CardHeader></Card>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Ledger by account</CardTitle><CardDescription>Double entry: every posting sums to zero.</CardDescription></CardHeader>
          <CardContent><Table><TableBody>{accounts.map((a) => <TableRow key={a.account}><TableCell>{label(a.account)}</TableCell><TableCell className="text-right font-mono">{gbp(a.total)}</TableCell></TableRow>)}
            <TableRow><TableCell className="text-muted-foreground">Transfers to sellers (ledger)</TableCell><TableCell className="text-right font-mono">{gbp(transfers)}</TableCell></TableRow></TableBody></Table></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Disputes</CardTitle></CardHeader>
          <CardContent><Table><TableHeader><TableRow><TableHead>Dispute</TableHead><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
            <TableBody>{disputes.map((d) => <TableRow key={d.stripe_dispute_id}><TableCell className="font-mono text-xs">{d.stripe_dispute_id.slice(0, 14)}</TableCell><TableCell>{label(d.reason)}</TableCell><TableCell><Badge variant={d.status === 'lost' ? 'destructive' : 'secondary'}>{label(d.status)}</Badge></TableCell><TableCell className="text-right">{gbp(d.amount_cents)}</TableCell></TableRow>)}
            {!disputes.length && <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">None.</TableCell></TableRow>}</TableBody></Table></CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader><CardTitle className="text-base">Dead letters</CardTitle><CardDescription>Events that failed 5 times. Fix the cause, then replay.</CardDescription></CardHeader>
        <CardContent><Table><TableHeader><TableRow><TableHead>Event</TableHead><TableHead>Error</TableHead><TableHead>Since</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{dlq.map((m) => <TableRow key={m.msg_id}><TableCell className="font-mono text-xs">{m.message.id}</TableCell><TableCell className="max-w-96 truncate text-destructive">{m.message.error}</TableCell><TableCell>{when(m.enqueued_at)}</TableCell><TableCell className="text-right"><ReplayButton msgId={m.msg_id} /></TableCell></TableRow>)}
          {!dlq.length && <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">Empty.</TableCell></TableRow>}</TableBody></Table></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Latest Stripe events</CardTitle><CardDescription>Stored once by event id before any work; duplicates are dropped.</CardDescription></CardHeader>
        <CardContent><Table><TableHeader><TableRow><TableHead>Type</TableHead><TableHead>Received</TableHead><TableHead>Processed</TableHead><TableHead className="text-right">Attempts</TableHead></TableRow></TableHeader>
          <TableBody>{events.map((e) => <TableRow key={e.id}><TableCell className="font-mono text-xs">{e.type}</TableCell><TableCell>{when(e.received_at)}</TableCell><TableCell>{e.processed_at ? when(e.processed_at) : <span className="text-amber-700">{e.last_error ?? 'queued'}</span>}</TableCell><TableCell className="text-right">{e.attempts}</TableCell></TableRow>)}</TableBody></Table></CardContent>
      </Card>
    </div>
  );
}
