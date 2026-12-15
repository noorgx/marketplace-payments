'use client';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { confirmDelivered } from '../actions';

export function ConfirmButton({ sellerOrderId, orderId }: { sellerOrderId: string; orderId: string }) {
  const [pending, start] = useTransition();
  return <Button size="sm" disabled={pending} onClick={() => start(async () => {
    const r = await confirmDelivered(sellerOrderId, orderId);
    if (r.error) toast.error(r.error); else toast.success('Thanks. The maker has been paid.');
  })}>Confirm delivery</Button>;
}
