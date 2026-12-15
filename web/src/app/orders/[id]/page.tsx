import { connection } from 'next/server';
import { notFound, redirect } from 'next/navigation';
import { currentUser, supabaseServer } from '@/lib/supabase/server';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { gbp, when } from '@/lib/format';
import { StatusBadge } from '../status-badge';
import { ClearBasket } from './clear-basket';
import { ConfirmButton } from './confirm-button';


export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ paid?: string }> }) {
  await connection();   // per-request data
  const { id } = await params;
  const { paid } = await searchParams;
  const user = await currentUser();
  if (!user) redirect(`/login?next=/orders/${id}`);
  const { data: order } = await (await supabaseServer()).from('orders')
    .select('id, status, total_cents, tax_cents, created_at, paid_at, seller_orders(id, status, subtotal_cents, shipping_cents, tax_cents, refunded_cents, tracking_number, release_after, hold_reason, sellers(display_name), order_items(id, title, unit_cents, quantity))')
    .eq('id', id).maybeSingle();
  if (!order) notFound();

  return (
    <div className="grid gap-4">
      {paid && <ClearBasket />}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-3">Order <span className="font-mono text-base">{order.id.slice(0, 8)}</span> <StatusBadge status={order.status} /></CardTitle>
          <CardDescription>
            {order.status === 'pending_payment' ? 'Waiting for the payment to be confirmed. This page updates when Stripe tells us.' : `Paid ${when(order.paid_at)}: ${gbp(order.total_cents)} including ${gbp(order.tax_cents)} VAT.`}
          </CardDescription>
        </CardHeader>
      </Card>
      {(order.seller_orders ?? []).map((so) => {
        const shop = Array.isArray(so.sellers) ? so.sellers[0] : so.sellers;
        return (
          <Card key={so.id}>
            <CardHeader className="flex flex-row items-start justify-between gap-4">
              <div className="grid gap-1">
                <CardTitle className="text-base">{shop?.display_name}</CardTitle>
                <CardDescription>
                  {so.status === 'paid' && 'Preparing your order.'}
                  {so.status === 'shipped' && `Shipped, tracking ${so.tracking_number}. The maker is paid when you confirm delivery, or automatically on ${when(so.release_after)}.`}
                  {so.status === 'delivered' && 'Delivered.'}
                  {so.status === 'paid_out' && 'Delivered. The maker has been paid.'}
                  {so.status === 'refunded' && `Refunded ${gbp(so.refunded_cents)}.`}
                  {so.status === 'disputed' && 'Your card issuer decided this dispute.'}
                  {so.hold_reason && ' Under dispute with your card issuer.'}
                </CardDescription>
              </div>
              <div className="flex items-center gap-2"><StatusBadge status={so.status} />{so.status === 'shipped' && !so.hold_reason && <ConfirmButton sellerOrderId={so.id} orderId={order.id} />}</div>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader><TableRow><TableHead>Item</TableHead><TableHead className="w-16">Qty</TableHead><TableHead className="text-right">Price</TableHead></TableRow></TableHeader>
                <TableBody>
                  {(so.order_items ?? []).map((i) => <TableRow key={i.id}><TableCell>{i.title}</TableCell><TableCell>{i.quantity}</TableCell><TableCell className="text-right">{gbp(i.unit_cents * i.quantity)}</TableCell></TableRow>)}
                  <TableRow><TableCell className="text-muted-foreground">Shipping</TableCell><TableCell /><TableCell className="text-right">{gbp(so.shipping_cents)}</TableCell></TableRow>
                  <TableRow><TableCell className="text-muted-foreground">VAT</TableCell><TableCell /><TableCell className="text-right">{gbp(so.tax_cents)}</TableCell></TableRow>
                  {so.refunded_cents > 0 && <TableRow><TableCell className="text-muted-foreground">Refunded</TableCell><TableCell /><TableCell className="text-right">-{gbp(so.refunded_cents)}</TableCell></TableRow>}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
