import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/supabase/server';
import { onboardingUrl } from '@/server/sellers';

/** Creates a fresh one-time Stripe onboarding link and sends the seller there (also the refresh_url). */
export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL('/login?next=/seller', request.url));
  const [s] = await db()<{ id: string }[]>`select id from sellers where user_id = ${user.id}`;
  if (!s) return NextResponse.redirect(new URL('/seller', request.url));
  return NextResponse.redirect(await onboardingUrl(s.id));
}
