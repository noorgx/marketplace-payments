'use server';
import { revalidatePath } from 'next/cache';
import { currentUser } from '@/lib/supabase/server';
import { confirmDelivery, PayoutError } from '@/server/payouts';

export async function confirmDelivered(sellerOrderId: string, orderId: string): Promise<{ error?: string }> {
  const user = await currentUser();
  if (!user) return { error: 'Sign in first.' };
  try {
    await confirmDelivery(user.id, sellerOrderId);
  } catch (e) {
    return { error: e instanceof PayoutError ? e.message : 'Could not confirm right now.' };
  }
  revalidatePath(`/orders/${orderId}`);
  return {};
}
