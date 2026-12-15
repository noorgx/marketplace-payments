import { describe, expect, it } from 'vitest';
import { splitOrder } from './money';

const lines = [
  { sellerId: 'a', unitAmount: 1999, quantity: 2, tax: 800 },   // 39.98 + 8.00 VAT
  { sellerId: 'b', unitAmount: 4500, quantity: 1, tax: 900 },
  { sellerId: 'a', unitAmount: 350, quantity: 3, tax: 210 },
];

describe('splitOrder', () => {
  it('splits per seller: subtotal, platform fee, tax withheld, payout', () => {
    const s = splitOrder({ lines, shipping: { a: 495, b: 0 }, feeBps: 1000 });

    expect(s.sellers.a).toEqual({ subtotal: 5048, shipping: 495, tax: 1010, fee: 554, payout: 4989 });
    expect(s.sellers.b).toEqual({ subtotal: 4500, shipping: 0, tax: 900, fee: 450, payout: 4050 });
  });

  it('accounts for every cent of the charge', () => {
    const s = splitOrder({ lines, shipping: { a: 495, b: 0 }, feeBps: 1000 });
    const payouts = Object.values(s.sellers).reduce((n, x) => n + x.payout + x.fee + x.tax, 0);

    expect(s.total).toBe(5048 + 495 + 1010 + 4500 + 900);
    expect(payouts).toBe(s.total);
  });

  it('rounds the fee half up per seller, never splitting a cent between two sellers', () => {
    const s = splitOrder({ lines: [{ sellerId: 'a', unitAmount: 5, quantity: 1, tax: 0 }], shipping: {}, feeBps: 1000 });

    expect(s.sellers.a.fee).toBe(1);        // 0.5 cent rounds up
    expect(s.sellers.a.payout).toBe(4);
  });

  it('refuses amounts that are not whole cents or are negative', () => {
    expect(() => splitOrder({ lines: [{ sellerId: 'a', unitAmount: 10.5, quantity: 1, tax: 0 }], shipping: {}, feeBps: 1000 })).toThrow();
    expect(() => splitOrder({ lines: [{ sellerId: 'a', unitAmount: 100, quantity: -1, tax: 0 }], shipping: {}, feeBps: 1000 })).toThrow();
  });
});
