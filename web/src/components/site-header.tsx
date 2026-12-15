import Link from 'next/link';
import { connection } from 'next/server';
import { currentUser } from '@/lib/supabase/server';
import { db } from '@/lib/db';
import { Button, buttonVariants } from '@/components/ui/button';
import { signOut } from '@/app/login/actions';

export async function SiteHeader() {
  await connection();   // per-request: session cookie and a database read
  const user = await currentUser();
  const [roles] = user
    ? await db()<{ seller: boolean; admin: boolean }[]>`select exists (select 1 from sellers where user_id = ${user.id}) as seller,
        coalesce((select is_admin from profiles where user_id = ${user.id}), false) as admin`
    : [{ seller: false, admin: false }];
  return (
    <header className="border-b bg-background">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4">
        <Link href="/" className="font-semibold tracking-tight">Makers Market</Link>
        <nav className="flex gap-4 text-sm text-muted-foreground">
          <Link href="/" className="hover:text-foreground">Shop</Link>
          {user && <Link href="/orders" className="hover:text-foreground">My orders</Link>}
          {user && <Link href="/seller" className="hover:text-foreground">{roles.seller ? 'Seller dashboard' : 'Sell here'}</Link>}
          {roles.admin && <Link href="/admin" className="hover:text-foreground">Admin</Link>}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm">
          <Link href="/cart" className="text-muted-foreground hover:text-foreground">Basket</Link>
          {user ? (
            <form action={signOut}><span className="mr-3 text-muted-foreground">{user.email}</span><Button type="submit" variant="outline" size="sm">Sign out</Button></form>
          ) : (
            <Link className={buttonVariants({ size: 'sm' })} href="/login">Sign in</Link>
          )}
        </div>
      </div>
    </header>
  );
}
