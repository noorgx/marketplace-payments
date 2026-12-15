import { describe, expect, it } from 'vitest';
import { refundSplit } from './refund';

// Seller order: goods + shipping 5543, VAT 1010, fee 554, payout 4989 (from money.test.ts).
const so = { subtotal: 5048, shipping: 495, tax: 1010, fee: 554, payout: 4989, refunded: 0, refundedTax: 0, refundedFee: 0, refundedSeller: 0 };
const total = 5543 + 1010;

describe('refundSplit', () => {
  it('a full refund gives back exactly the tax, fee and seller share', () => {
    expect(refundSplit(so, total)).toEqual({ tax: 1010, fee: 554, seller: 4989 });
  });

  it('a partial refund splits in proportion and adds up to the amount', () => {
    const r = refundSplit(so, 1000);
    expect(r.tax + r.fee + r.seller).toBe(1000);
    expect(r).toEqual({ tax: 154, fee: 85, seller: 761 });
  });

  it('partial refunds that add up to the total give back exactly what the order held', () => {
    let state = { ...so };
    const parts = [1000, 2500, 333, total - 1000 - 2500 - 333];
    const sum = { tax: 0, fee: 0, seller: 0 };
    for (const p of parts) {
      const r = refundSplit(state, p);
      sum.tax += r.tax; sum.fee += r.fee; sum.seller += r.seller;
      state = { ...state, refunded: state.refunded + p, refundedTax: state.refundedTax + r.tax, refundedFee: state.refundedFee + r.fee, refundedSeller: state.refundedSeller + r.seller };
    }
    expect(sum).toEqual({ tax: 1010, fee: 554, seller: 4989 });
  });

  it('refuses more than is left', () => {
    expect(() => refundSplit({ ...so, refunded: 6000 }, 600)).toThrow(/more than/);
    expect(() => refundSplit(so, 0)).toThrow();
  });
});
