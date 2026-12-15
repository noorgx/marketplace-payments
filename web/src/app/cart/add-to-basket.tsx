'use client';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { basket, type BasketLine } from './store';

export function AddToBasket({ product }: { product: Omit<BasketLine, 'quantity'> }) {
  return <Button size="sm" onClick={() => { basket.add(product); toast.success(`${product.title} added to your basket`); }}>Add</Button>;
}
