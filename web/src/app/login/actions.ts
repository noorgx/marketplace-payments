'use server';
import { redirect } from 'next/navigation';
import { supabaseServer } from '@/lib/supabase/server';

export async function signIn(_: unknown, form: FormData): Promise<string | undefined> {
  const supabase = await supabaseServer();
  const email = String(form.get('email') ?? '');
  const password = String(form.get('password') ?? '');
  const mode = String(form.get('mode') ?? 'in');
  const { error } = mode === 'up'
    ? await supabase.auth.signUp({ email, password })
    : await supabase.auth.signInWithPassword({ email, password });
  if (error) return error.message;
  const next = String(form.get('next') || '/');
  redirect(next.startsWith('/') && !next.startsWith('//') ? next : '/');   // same-site paths only
}

export async function signOut() {
  await (await supabaseServer()).auth.signOut();
  redirect('/');
}
