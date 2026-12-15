/**
 * How one checkout splits between sellers, the platform and the tax authority. Integer cents only.
 *
 * The marketplace is the merchant of record and liable for tax (Stripe Tax, liability = self), so tax is withheld
 * from what sellers receive. The platform fee is charged on goods plus shipping, rounded half up per seller.
 * Invariant: sum(payout + fee + tax) over sellers === total charged.
 */
export type Line = { sellerId: string; unitAmount: number; quantity: number; tax: number };

export type SellerSplit = { subtotal: number; shipping: number; tax: number; fee: number; payout: number };

export type OrderSplit = { total: number; sellers: Record<string, SellerSplit> };

function cents(n: number, what: string): number {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`${what} must be a whole, non-negative number of cents: ${n}`);
  return n;
}

export function splitOrder(input: { lines: Line[]; shipping: Record<string, number>; feeBps: number }): OrderSplit {
  cents(input.feeBps, 'feeBps');
  const sellers: Record<string, SellerSplit> = {};

  for (const l of input.lines) {
    const s = (sellers[l.sellerId] ??= { subtotal: 0, shipping: 0, tax: 0, fee: 0, payout: 0 });
    s.subtotal += cents(l.unitAmount, 'unitAmount') * cents(l.quantity, 'quantity');
    s.tax += cents(l.tax, 'tax');
  }

  let total = 0;
  for (const [id, s] of Object.entries(sellers)) {
    s.shipping = cents(input.shipping[id] ?? 0, 'shipping');
    const base = s.subtotal + s.shipping;
    s.fee = Math.floor((base * input.feeBps + 5000) / 10000);   // half up, in integers
    s.payout = base - s.fee;
    total += base + s.tax;
  }

  return { total, sellers };
}
