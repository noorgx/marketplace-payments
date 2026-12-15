import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

/** Supabase as the signed-in user: every read goes through RLS. */
export async function supabaseServer() {
  const store = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => { try { list.forEach(({ name, value, options }) => store.set(name, value, options)); } catch { /* server component: middleware refreshes */ } },
    },
  });
}

export async function currentUser() {
  const { data } = await (await supabaseServer()).auth.getUser();
  return data.user;
}
