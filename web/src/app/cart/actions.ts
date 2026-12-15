'use server';
import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/supabase/server';
import { CheckoutError, startCheckout } from '@/server/checkout';

export async function checkout(lines: { productId: string; quantity: number }[]): Promise<{ error: string } | never> {
  const user = await currentUser();
  if (!user) redirect('/login?next=/cart');
  let url: string;
  try {
    ({ url } = await startCheckout({ id: user.id, email: user.email }, lines));
  } catch (e) {
    if (e instanceof CheckoutError) return { error: e.message };
    console.error('checkout failed', e);
    return { error: 'Checkout is not available right now. Please try again.' };
  }
  redirect(url);
}
