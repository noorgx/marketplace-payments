/**
 * What a refund of `amount` on one seller order gives back from each pot: tax (the marketplace owes less), the
 * platform fee, and the seller's share. Computed on running totals, so rounding never drifts: refunds that add up to
 * the order total return exactly its tax, fee and payout.
 */
export type RefundState = {
  subtotal: number; shipping: number; tax: number; fee: number; payout: number;
  refunded: number; refundedTax: number; refundedFee: number; refundedSeller: number;
};
export type RefundSplit = { tax: number; fee: number; seller: number };

const halfUp = (num: number, den: number) => Math.floor((2 * num + den) / (2 * den));

export function refundSplit(so: RefundState, amount: number): RefundSplit {
  const base = so.subtotal + so.shipping;
  const total = base + so.tax;
  if (!Number.isInteger(amount) || amount < 1) throw new RangeError(`refund must be a positive whole number of cents: ${amount}`);
  if (so.refunded + amount > total) throw new RangeError(`refund of ${amount} is more than the ${total - so.refunded} left on this order`);

  const cumulative = so.refunded + amount;
  const cumTax = halfUp(so.tax * cumulative, total);
  const cumBase = cumulative - cumTax;
  const cumFee = base === 0 ? 0 : halfUp(so.fee * cumBase, base);

  const tax = cumTax - so.refundedTax;
  const fee = cumFee - so.refundedFee;
  return { tax, fee, seller: amount - tax - fee };
}
