'use client';
import { useTransition, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { gbp } from '@/lib/format';
import { checkout } from './actions';
import { basket, useBasket } from './store';

export default function CartPage() {
  const lines = useBasket();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const sellers = [...new Set(lines.map((l) => l.seller))];
  const goods = lines.reduce((n, l) => n + l.price * l.quantity, 0);

  if (!lines.length) return <Card className="mx-auto max-w-xl"><CardHeader><CardTitle>Your basket is empty</CardTitle></CardHeader><CardContent><Link className="underline" href="/">Browse the shop</Link></CardContent></Card>;

  return (
    <Card className="mx-auto max-w-3xl">
      <CardHeader><CardTitle>Basket</CardTitle><p className="text-sm text-muted-foreground">{sellers.length} {sellers.length === 1 ? 'maker' : 'makers'}, one payment. Shipping and VAT are added at checkout.</p></CardHeader>
      <CardContent>
        <Table>
          <TableHeader><TableRow><TableHead>Item</TableHead><TableHead>Maker</TableHead><TableHead className="w-24">Qty</TableHead><TableHead className="text-right">Price</TableHead></TableRow></TableHeader>
          <TableBody>
            {lines.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="font-medium">{l.title}</TableCell>
                <TableCell className="text-muted-foreground">{l.seller}</TableCell>
                <TableCell><Input aria-label={`Quantity of ${l.title}`} type="number" min={0} max={20} value={l.quantity} onChange={(e) => basket.set(l.id, Number(e.target.value))} /></TableCell>
                <TableCell className="text-right">{gbp(l.price * l.quantity)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <CardFooter className="flex items-center justify-between">
        <div><div className="text-sm text-muted-foreground">Goods</div><div className="text-lg font-semibold">{gbp(goods)}</div></div>
        <div className="flex items-center gap-3">
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <Button disabled={pending} onClick={() => start(async () => {
            const r = await checkout(lines.map((l) => ({ productId: l.id, quantity: l.quantity })));
            if (r?.error) setError(r.error);
          })}>{pending ? 'Opening checkout...' : 'Checkout'}</Button>
        </div>
      </CardFooter>
    </Card>
  );
}
