import { connection } from 'next/server';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/supabase/server';
import { syncSellerAccount } from '@/server/sellers';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { gbp, when } from '@/lib/format';
import { StatusBadge } from '../orders/status-badge';
import { AddProductForm, CreateShopForm, RefundButton, ShipButton } from './forms';


export default async function SellerPage({ searchParams }: { searchParams: Promise<{ onboarded?: string }> }) {
  await connection();   // per-request data
  const user = await currentUser();
  if (!user) redirect('/login?next=/seller');
  const sql = db();
  let [seller] = await sql<{ id: string; display_name: string; status: string; stripe_account_id: string | null }[]>`select id, display_name, status, stripe_account_id from sellers where user_id = ${user.id}`;

  if (!seller) {
    return <Card className="max-w-xl"><CardHeader><CardTitle>Sell on Makers Market</CardTitle><CardDescription>10% fee on goods and shipping. Buyers pay VAT at checkout; the marketplace files it. You are paid when the order arrives.</CardDescription></CardHeader><CardContent><CreateShopForm /></CardContent></Card>;
  }
  if ((await searchParams).onboarded && seller.stripe_account_id && seller.status !== 'active') {
    seller = { ...seller, status: await syncSellerAccount(seller.stripe_account_id) };   // do not wait for the webhook on return
  }

  const orders = await sql<{ id: string; order_id: string; status: string; subtotal_cents: number; shipping_cents: number; tax_cents: number; fee_cents: number;
    payout_cents: number; refunded_cents: number; refunded_seller_cents: number; release_after: Date | null; hold_reason: string | null; paid_at: Date; items: string }[]>`
    select so.*, o.paid_at, string_agg(i.quantity || ' x ' || i.title, ', ') as items from seller_orders so join orders o on o.id = so.order_id
    join order_items i on i.seller_order_id = so.id where so.seller_id = ${seller.id} and so.status not in ('pending_payment', 'expired')
    group by so.id, o.paid_at order by o.paid_at desc limit 50`;
  const products = await sql<{ id: string; title: string; price_cents: number; shipping_cents: number; stock: number }[]>`
    select id, title, price_cents, shipping_cents, stock from products where seller_id = ${seller.id} order by created_at desc`;
  const [money] = await sql<{ held: number; paid: number; refunded: number }[]>`select
      coalesce(sum(payout_cents - refunded_seller_cents) filter (where transfer_id is null and status in ('paid', 'shipped', 'delivered')), 0)::int as held,
      coalesce(sum(payout_cents - refunded_seller_cents) filter (where status = 'paid_out'), 0)::int as paid,
      coalesce(sum(refunded_cents), 0)::int as refunded
    from seller_orders where seller_id = ${seller.id}`;

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between">
        <div><h1 className="text-2xl font-semibold tracking-tight">{seller.display_name}</h1><p className="text-sm text-muted-foreground">Seller dashboard</p></div>
        <StatusBadge status={seller.status} />
      </div>
      {seller.status !== 'active' && (
        <Card className="border-amber-300 bg-amber-50">
          <CardHeader><CardTitle className="text-base">Set up payouts to start selling</CardTitle><CardDescription>Stripe checks your identity and bank account. Your products appear in the shop once Stripe can pay you.</CardDescription></CardHeader>
          <CardContent><Link className={buttonVariants()} href="/seller/onboard">Set up payouts with Stripe</Link></CardContent>
        </Card>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><CardHeader><CardDescription>Held until delivery</CardDescription><CardTitle className="text-2xl">{gbp(money.held)}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Paid to your Stripe balance</CardDescription><CardTitle className="text-2xl">{gbp(money.paid)}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Refunded to buyers</CardDescription><CardTitle className="text-2xl">{gbp(money.refunded)}</CardTitle></CardHeader></Card>
      </div>
      <Card>
        <CardHeader><CardTitle className="text-base">Orders</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Paid</TableHead><TableHead>Items</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Sale</TableHead><TableHead className="text-right">Fee</TableHead><TableHead className="text-right">You get</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {orders.map((o) => (
                <TableRow key={o.id}>
                  <TableCell className="whitespace-nowrap">{when(o.paid_at)}</TableCell>
                  <TableCell className="max-w-64 truncate">{o.items}</TableCell>
                  <TableCell><div className="flex flex-col gap-1"><StatusBadge status={o.status} />{o.hold_reason && <span className="text-xs text-destructive">held: {o.hold_reason.split(' ')[0]}</span>}{o.status === 'shipped' && <span className="text-xs text-muted-foreground">pays {when(o.release_after)}</span>}</div></TableCell>
                  <TableCell className="text-right">{gbp(o.subtotal_cents + o.shipping_cents)}</TableCell>
                  <TableCell className="text-right text-muted-foreground">-{gbp(o.fee_cents)}</TableCell>
                  <TableCell className="text-right font-medium">{gbp(o.payout_cents - o.refunded_seller_cents)}</TableCell>
                  <TableCell className="flex justify-end gap-2">
                    {o.status === 'paid' && <ShipButton id={o.id} />}
                    {['paid', 'shipped', 'delivered', 'paid_out'].includes(o.status) && !o.hold_reason && <RefundButton id={o.id} max={o.subtotal_cents + o.shipping_cents + o.tax_cents - o.refunded_cents} />}
                  </TableCell>
                </TableRow>
              ))}
              {!orders.length && <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground">No orders yet.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Products</CardTitle></CardHeader>
        <CardContent className="grid gap-6">
          <AddProductForm />
          <Table>
            <TableHeader><TableRow><TableHead>Product</TableHead><TableHead className="text-right">Price</TableHead><TableHead className="text-right">Shipping</TableHead><TableHead className="text-right">Stock</TableHead></TableRow></TableHeader>
            <TableBody>{products.map((p) => <TableRow key={p.id}><TableCell>{p.title}</TableCell><TableCell className="text-right">{gbp(p.price_cents)}</TableCell><TableCell className="text-right">{gbp(p.shipping_cents)}</TableCell><TableCell className="text-right">{p.stock}</TableCell></TableRow>)}</TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
