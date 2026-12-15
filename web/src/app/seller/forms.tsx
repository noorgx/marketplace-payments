'use client';
import { useActionState, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { addProduct, createShop, refund, ship } from './actions';

function Notice({ state }: { state?: { error?: string; ok?: string } }) {
  if (state?.error) return <p className="text-sm text-destructive" role="alert">{state.error}</p>;
  if (state?.ok) return <p className="text-sm text-emerald-700">{state.ok}</p>;
  return null;
}

export function CreateShopForm() {
  const [state, action, pending] = useActionState(createShop, {});
  return (
    <form action={action} className="flex max-w-md flex-col gap-3">
      <Label htmlFor="name">Shop name</Label>
      <Input id="name" name="name" required minLength={2} maxLength={60} placeholder="Clay Studio" />
      <Notice state={state} />
      <Button type="submit" disabled={pending} className="self-start">Create shop</Button>
    </form>
  );
}

export function AddProductForm() {
  const [state, action, pending] = useActionState(addProduct, {});
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-6">
      <div className="grid gap-1 sm:col-span-2"><Label htmlFor="title">Product</Label><Input id="title" name="title" required /></div>
      <div className="grid gap-1 sm:col-span-4"><Label htmlFor="description">Description</Label><Input id="description" name="description" /></div>
      <div className="grid gap-1"><Label htmlFor="price">Price (GBP)</Label><Input id="price" name="price" type="number" step="0.01" min="0.5" required /></div>
      <div className="grid gap-1"><Label htmlFor="shipping">Shipping (GBP)</Label><Input id="shipping" name="shipping" type="number" step="0.01" min="0" defaultValue="0" /></div>
      <div className="grid gap-1"><Label htmlFor="stock">Stock</Label><Input id="stock" name="stock" type="number" min="0" required defaultValue="10" /></div>
      <div className="flex items-end sm:col-span-3"><Button type="submit" disabled={pending}>Add product</Button></div>
      <div className="sm:col-span-6"><Notice state={state} /></div>
    </form>
  );
}

export function ShipButton({ id }: { id: string }) {
  const [tracking, setTracking] = useState('');
  const [pending, start] = useTransition();
  return (
    <Dialog>
      <DialogTrigger render={<Button size="sm" />}>Mark shipped</DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Mark as shipped</DialogTitle><DialogDescription>You are paid when the buyer confirms delivery, or 14 days after shipping.</DialogDescription></DialogHeader>
        <Label htmlFor={`t-${id}`}>Tracking number</Label>
        <Input id={`t-${id}`} value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="RM123456789GB" />
        <DialogFooter><Button disabled={pending} onClick={() => start(async () => { const r = await ship(id, tracking); if (r.error) toast.error(r.error); else toast.success(r.ok!); })}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RefundButton({ id, max }: { id: string; max: number }) {
  const [amount, setAmount] = useState((max / 100).toFixed(2));
  const [reason, setReason] = useState('');
  const [pending, start] = useTransition();
  return (
    <Dialog>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>Refund</DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Refund the buyer</DialogTitle><DialogDescription>If you were already paid, your share comes back from your Stripe balance first.</DialogDescription></DialogHeader>
        <Label htmlFor={`a-${id}`}>Amount (GBP, up to {(max / 100).toFixed(2)})</Label>
        <Input id={`a-${id}`} type="number" step="0.01" min="0.01" max={max / 100} value={amount} onChange={(e) => setAmount(e.target.value)} />
        <Label htmlFor={`r-${id}`}>Reason</Label>
        <Input id={`r-${id}`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Arrived damaged" />
        <DialogFooter><Button disabled={pending} variant="destructive" onClick={() => start(async () => { const r = await refund(id, Number(amount), reason); if (r.error) toast.error(r.error); else toast.success(r.ok!); })}>Refund</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
