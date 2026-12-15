import { env } from '@/lib/env';
import { db } from '@/lib/db';
import { stripe } from '@/lib/stripe';

export type CartLine = { productId: string; quantity: number };
export class CheckoutError extends Error {}

type ItemRow = { id: string; seller_order_id: string; title: string; unit_cents: number; quantity: number; tax_code: string; product_id: string };

/**
 * Reserves stock and writes the order (one seller order per seller) in one transaction, then opens a Stripe Checkout
 * session for the whole basket. Separate charges and transfers: the marketplace takes the payment, sellers are paid
 * later. Line items go to Stripe in a fixed order (items by seller order, then one shipping line per seller); the
 * payment handler matches Stripe's line items back by that order.
 */
export async function startCheckout(buyer: { id: string; email?: string | null }, cart: CartLine[]): Promise<{ orderId: string; url: string }> {
  if (!cart.length) throw new CheckoutError('Your basket is empty.');
  const qty = new Map<string, number>();
  for (const l of cart) {
    if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 20) throw new CheckoutError('Quantities must be between 1 and 20.');
    qty.set(l.productId, (qty.get(l.productId) ?? 0) + l.quantity);
  }

  const sql = db();
  const { orderId, items, shipping } = await sql.begin(async (tx) => {
    const ids = [...qty.keys()].sort();   // lock in a fixed order: two baskets never wait on each other in a cycle
    const products = await tx<{ id: string; seller_id: string; title: string; price_cents: number; shipping_cents: number; stock: number; tax_code: string; active: boolean; seller_status: string; seller_name: string }[]>`
      select p.id, p.seller_id, p.title, p.price_cents, p.shipping_cents, p.stock, p.tax_code, p.active, s.status as seller_status, s.display_name as seller_name
      from products p join sellers s on s.id = p.seller_id where p.id = any(${ids}::uuid[]) order by p.id for update of p`;
    if (products.length !== ids.length) throw new CheckoutError('A product in your basket no longer exists.');
    for (const p of products) {
      if (!p.active || p.seller_status !== 'active') throw new CheckoutError(`${p.title} is not for sale right now.`);
      if (p.stock < qty.get(p.id)!) throw new CheckoutError(`Only ${p.stock} of ${p.title} left.`);
    }
    for (const p of products) await tx`update products set stock = stock - ${qty.get(p.id)!} where id = ${p.id}`;

    const [order] = await tx<{ id: string }[]>`insert into orders (buyer_id) values (${buyer.id}) returning id`;
    const bySeller = new Map<string, (typeof products)[number][]>();
    for (const p of products) bySeller.set(p.seller_id, [...(bySeller.get(p.seller_id) ?? []), p]);

    const shipping: { sellerOrderId: string; seller: string; cents: number }[] = [];
    for (const [sellerId, list] of [...bySeller.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const subtotal = list.reduce((n, p) => n + p.price_cents * qty.get(p.id)!, 0);
      const ship = Math.max(...list.map((p) => p.shipping_cents));   // combined shipping: the dearest item's rate
      const [so] = await tx<{ id: string }[]>`insert into seller_orders (order_id, seller_id, subtotal_cents, shipping_cents)
        values (${order.id}, ${sellerId}, ${subtotal}, ${ship}) returning id`;
      for (const p of list) {
        await tx`insert into order_items (order_id, seller_order_id, product_id, title, unit_cents, quantity)
          values (${order.id}, ${so.id}, ${p.id}, ${p.title}, ${p.price_cents}, ${qty.get(p.id)!})`;
      }
      shipping.push({ sellerOrderId: so.id, seller: list[0].seller_name, cents: ship });
    }
    const items = await tx<ItemRow[]>`select i.id, i.seller_order_id, i.title, i.unit_cents, i.quantity, p.tax_code, i.product_id
      from order_items i join products p on p.id = i.product_id where i.order_id = ${order.id} order by i.seller_order_id, i.id`;
    return { orderId: order.id, items, shipping: shipping.sort((a, b) => a.sellerOrderId.localeCompare(b.sellerOrderId)) };
  });

  const e = env();
  try {
    const session = await stripe().checkout.sessions.create({
      mode: 'payment',
      client_reference_id: orderId,
      customer_email: buyer.email ?? undefined,
      metadata: { order_id: orderId },
      payment_intent_data: { transfer_group: `order_${orderId}`, metadata: { order_id: orderId } },
      automatic_tax: { enabled: true, liability: { type: 'self' } },   // the marketplace collects and remits the tax
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
      success_url: `${e.APP_URL}/orders/${orderId}?paid=1`,
      cancel_url: `${e.APP_URL}/cart`,
      line_items: [
        ...items.map((i) => ({ quantity: i.quantity, price_data: { currency: 'gbp', unit_amount: i.unit_cents, tax_behavior: 'exclusive' as const,
          product_data: { name: i.title, tax_code: i.tax_code, metadata: { order_item_id: i.id, product_id: i.product_id } } } })),
        ...shipping.filter((s) => s.cents > 0).map((s) => ({ quantity: 1, price_data: { currency: 'gbp', unit_amount: s.cents, tax_behavior: 'exclusive' as const,
          product_data: { name: `Shipping from ${s.seller}`, tax_code: 'txcd_92010001', metadata: { shipping_for: s.sellerOrderId } } } })),
      ],
    }, { idempotencyKey: `checkout-${orderId}` });
    await sql`update orders set checkout_session_id = ${session.id} where id = ${orderId}`;
    return { orderId, url: session.url! };
  } catch (err) {
    await releaseOrder(orderId);   // Stripe never saw a session: give the stock back now
    throw err;
  }
}

/** An unpaid order that will not be paid (session expired or never created): stock goes back, once. */
export async function releaseOrder(orderId: string): Promise<boolean> {
  return db().begin(async (tx) => {
    const [o] = await tx<{ status: string }[]>`select status from orders where id = ${orderId} for update`;
    if (!o || o.status !== 'pending_payment') return false;
    await tx`update products p set stock = p.stock + i.quantity from order_items i where i.order_id = ${orderId} and p.id = i.product_id`;
    await tx`update orders set status = 'expired' where id = ${orderId}`;
    await tx`update seller_orders set status = 'expired' where order_id = ${orderId}`;
    return true;
  });
}
