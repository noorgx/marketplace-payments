'use server';
import { revalidatePath } from 'next/cache';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/supabase/server';
import { replayDeadLetter } from '@/server/worker';

export async function requireAdmin() {
  const user = await currentUser();
  if (!user) return false;
  const [p] = await db()<{ is_admin: boolean }[]>`select is_admin from profiles where user_id = ${user.id}`;
  return p?.is_admin === true;
}

export async function replay(msgId: number): Promise<{ error?: string }> {
  if (!(await requireAdmin())) return { error: 'Admins only.' };
  try { await replayDeadLetter(msgId); } catch (e) { return { error: (e as Error).message }; }
  revalidatePath('/admin');
  return {};
}
