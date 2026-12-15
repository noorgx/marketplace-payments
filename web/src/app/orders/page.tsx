import { connection } from 'next/server';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { currentUser, supabaseServer } from '@/lib/supabase/server';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { gbp, when } from '@/lib/format';
import { StatusBadge } from './status-badge';

export default async function OrdersPage() {
  await connection();   // per-request data
  const user = await currentUser();
  if (!user) redirect('/login?next=/orders');
  const { data: orders } = await (await supabaseServer()).from('orders').select('id, status, total_cents, created_at, seller_orders(id)')
    .eq('buyer_id', user.id).neq('status', 'expired').order('created_at', { ascending: false });
  return (
    <Card>
      <CardHeader><CardTitle>My orders</CardTitle></CardHeader>
      <CardContent>
        <Table>
          <TableHeader><TableRow><TableHead>Order</TableHead><TableHead>Placed</TableHead><TableHead>Makers</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Total</TableHead></TableRow></TableHeader>
          <TableBody>
            {(orders ?? []).map((o) => (
              <TableRow key={o.id}>
                <TableCell><Link className="font-mono text-xs underline" href={`/orders/${o.id}`}>{o.id.slice(0, 8)}</Link></TableCell>
                <TableCell>{when(o.created_at)}</TableCell>
                <TableCell>{o.seller_orders?.length ?? 0}</TableCell>
                <TableCell><StatusBadge status={o.status} /></TableCell>
                <TableCell className="text-right">{gbp(o.total_cents)}</TableCell>
              </TableRow>
            ))}
            {!orders?.length && <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">No orders yet.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
