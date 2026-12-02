import { describe, expect, it } from "vitest";
import { PricingError, allocate, percentOf, priceOrder, refundValue } from "../../shared/money.ts";

describe("percentOf", () => {
  it("rounds half up on whole won", () => {
    expect(percentOf(1_000, 15)).toBe(150);
    expect(percentOf(1_050, 10)).toBe(105);
    expect(percentOf(1_005, 10)).toBe(101); // 100.5 → 101
    expect(percentOf(1_004, 10)).toBe(100); // 100.4 → 100
  });
});

describe("allocate", () => {
  it("always sums exactly to the amount", () => {
    for (const [amount, weights] of [
      [500, [140_000, 2_000, 3_500]],
      [1, [3, 3, 3]],
      [3, [1, 1, 1]],
      [99, [7, 13, 29, 51]],
      [0, [5, 5]],
    ] as [number, number[]][]) {
      const shares = allocate(amount, weights);
      expect(shares.reduce((a, b) => a + b, 0)).toBe(amount);
      shares.forEach((s, i) => expect(s).toBeLessThanOrEqual(weights[i]));
    }
  });

  it("is deterministic on ties (earlier line first)", () => {
    expect(allocate(2, [1, 1, 1])).toEqual([1, 1, 0]);
  });
});

describe("priceOrder", () => {
  it("scenario A: 후드 집업 + 엽서 2장 + 기타 3,500원 − 전체 500원 = 145,000원", () => {
    const r = priceOrder(
      [
        { unitPrice: 140_000, quantity: 1 },
        { unitPrice: 1_000, quantity: 2 },
        { unitPrice: 3_500, quantity: 1 },
      ],
      { type: "amount", value: 500 },
    );
    expect(r.subtotal).toBe(145_500);
    expect(r.orderDiscount).toBe(500);
    expect(r.total).toBe(145_000);
    expect(r.lines.reduce((a, l) => a + l.net, 0)).toBe(r.total);
    expect(r.lines.reduce((a, l) => a + l.orderDiscountShare, 0)).toBe(500);
  });

  it("applies item discounts before the order discount", () => {
    const r = priceOrder(
      [
        { unitPrice: 30_000, quantity: 2, discount: { type: "percent", value: 10 } },
        { unitPrice: 20_000, quantity: 1, discount: { type: "amount", value: 1_000 } },
      ],
      { type: "percent", value: 5 },
    );
    expect(r.lines[0].itemDiscount).toBe(6_000);
    expect(r.lines[1].itemDiscount).toBe(1_000);
    expect(r.itemDiscountTotal).toBe(7_000);
    expect(r.orderDiscount).toBe(percentOf(73_000, 5));
    expect(r.total).toBe(73_000 - 3_650);
    expect(r.lines.reduce((a, l) => a + l.net, 0)).toBe(r.total);
  });

  it("rejects invalid input", () => {
    expect(() => priceOrder([{ unitPrice: -1, quantity: 1 }])).toThrow(PricingError);
    expect(() => priceOrder([{ unitPrice: 1_000, quantity: 0 }])).toThrow(PricingError);
    expect(() => priceOrder([{ unitPrice: 1_000, quantity: 1.5 }])).toThrow(PricingError);
    expect(() => priceOrder([{ unitPrice: 1_000.5, quantity: 1 }])).toThrow(PricingError);
    expect(() => priceOrder([{ unitPrice: 1_000, quantity: 1, discount: { type: "amount", value: 1_001 } }])).toThrow(PricingError);
    expect(() => priceOrder([{ unitPrice: 1_000, quantity: 1, discount: { type: "percent", value: 101 } }])).toThrow(PricingError);
    expect(() => priceOrder([{ unitPrice: 1_000, quantity: 1 }], { type: "amount", value: 1_001 })).toThrow(PricingError);
    expect(() => priceOrder([{ unitPrice: 10_000_001, quantity: 1 }])).toThrow(PricingError);
  });

  it("allows 100% discount (free gift) giving a 0 total", () => {
    const r = priceOrder([{ unitPrice: 1_000, quantity: 3 }], { type: "percent", value: 100 });
    expect(r.total).toBe(0);
  });
});

describe("refundValue", () => {
  it("never exceeds the line net across multiple partial refunds", () => {
    // line net 9,999 over 3 units with an odd discount share
    const net = 9_999;
    const first = refundValue(net, 3, 0, 1);
    const second = refundValue(net, 3, 1, 1);
    const third = refundValue(net, 3, 2, 1);
    expect(first + second + third).toBe(net);
    expect(refundValue(net, 3, 0, 3)).toBe(net);
  });

  it("scenario B: 머그컵 2개 60,000원 중 1개 환불 = 30,000원", () => {
    expect(refundValue(60_000, 2, 0, 1)).toBe(30_000);
  });
});
