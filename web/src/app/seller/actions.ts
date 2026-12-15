'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/supabase/server';
import { becomeSeller } from '@/server/sellers';
import { markShipped, PayoutError } from '@/server/payouts';
import { refundSellerOrder, RefundError } from '@/server/refunds';

type Result = { error?: string; ok?: string };

async function mySeller() {
  const user = await currentUser();
  if (!user) throw new Error('Sign in first.');
  const [s] = await db()<{ id: string }[]>`select id from sellers where user_id = ${user.id}`;
  return { user, sellerId: s?.id };
}

export async function createShop(_: Result, form: FormData): Promise<Result> {
  const { user } = await mySeller();
  try {
    await becomeSeller({ id: user.id, email: user.email! }, String(form.get('name') ?? ''));
  } catch (e) {
    return { error: (e as Error).message };
  }
  revalidatePath('/seller');
  return { ok: 'Shop created. Set up payouts next.' };
}

const product = z.object({
  title: z.string().trim().min(2).max(80),
  description: z.string().trim().max(400).default(''),
  price: z.coerce.number().positive().max(10000),
  shipping: z.coerce.number().min(0).max(100),
  stock: z.coerce.number().int().min(0).max(10000),
});

export async function addProduct(_: Result, form: FormData): Promise<Result> {
  const { sellerId } = await mySeller();
  if (!sellerId) return { error: 'Create your shop first.' };
  const p = product.safeParse(Object.fromEntries(form));
  if (!p.success) return { error: p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  await db()`insert into products (seller_id, title, description, price_cents, shipping_cents, stock)
    values (${sellerId}, ${p.data.title}, ${p.data.description}, ${Math.round(p.data.price * 100)}, ${Math.round(p.data.shipping * 100)}, ${p.data.stock})`;
  revalidatePath('/seller');
  return { ok: `${p.data.title} is listed.` };
}

export async function ship(sellerOrderId: string, tracking: string): Promise<Result> {
  const { sellerId } = await mySeller();
  if (!sellerId) return { error: 'No shop.' };
  try { await markShipped(sellerId, sellerOrderId, tracking.trim()); } catch (e) { return { error: e instanceof PayoutError ? e.message : 'Could not mark shipped.' }; }
  revalidatePath('/seller');
  return { ok: 'Marked shipped.' };
}

export async function refund(sellerOrderId: string, pounds: number, reason: string): Promise<Result> {
  const { sellerId } = await mySeller();
  if (!sellerId) return { error: 'No shop.' };
  try {
    await refundSellerOrder(sellerOrderId, Math.round(pounds * 100), reason || 'Refund from the seller', { sellerId });
  } catch (e) {
    return { error: e instanceof RefundError ? e.message : 'The refund did not go through. Try again in a minute.' };
  }
  revalidatePath('/seller');
  return { ok: 'Refunded.' };
}
