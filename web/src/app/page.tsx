import { connection } from 'next/server';
import { supabaseServer } from '@/lib/supabase/server';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { gbp } from '@/lib/format';
import { AddToBasket } from './cart/add-to-basket';


export default async function ShopPage() {
  await connection();   // per-request data
  const supabase = await supabaseServer();
  const { data: products } = await supabase.from('products')
    .select('id, title, description, price_cents, shipping_cents, stock, image_url, sellers!inner(display_name, status)')
    .eq('active', true).eq('sellers.status', 'active').order('created_at', { ascending: false }).limit(48);

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Handmade, from independent makers</h1>
        <p className="text-sm text-muted-foreground">One basket, many shops. Makers are paid when your order arrives.</p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {(products ?? []).map((p) => {
          const seller = Array.isArray(p.sellers) ? p.sellers[0] : p.sellers;
          return (
            <Card key={p.id} className="flex flex-col overflow-hidden pt-0">
              <div className="aspect-[4/3] bg-muted bg-cover bg-center" style={p.image_url ? { backgroundImage: `url(${p.image_url})` } : undefined} />
              <CardHeader className="gap-1">
                <CardTitle className="text-base">{p.title}</CardTitle>
                <p className="text-xs text-muted-foreground">by {seller?.display_name}</p>
              </CardHeader>
              <CardContent className="flex-1 text-sm text-muted-foreground">{p.description}</CardContent>
              <CardFooter className="flex items-center justify-between">
                <div>
                  <div className="font-semibold">{gbp(p.price_cents)}</div>
                  <div className="text-xs text-muted-foreground">{p.shipping_cents ? `+ ${gbp(p.shipping_cents)} shipping` : 'Free shipping'}</div>
                </div>
                {p.stock > 0 ? <AddToBasket product={{ id: p.id, title: p.title, price: p.price_cents, seller: seller?.display_name ?? '' }} /> : <Badge variant="secondary">Sold out</Badge>}
              </CardFooter>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
