export const MAX_UNIT_PRICE = 10_000_000;
export const MAX_QUANTITY = 999;
export const MAX_ORDER_TOTAL = 100_000_000;

export type DiscountType = "amount" | "percent";

export interface Discount {
  type: DiscountType;
  /** KRW for "amount", 0–100 integer for "percent". */
  value: number;
}

export interface PricingLineInput {
  unitPrice: number;
  quantity: number;
  discount?: Discount | null;
}

export interface PricedLine {
  gross: number;
  itemDiscount: number;
  orderDiscountShare: number;
  net: number;
}

export interface PricingResult {
  lines: PricedLine[];
  subtotal: number;
  itemDiscountTotal: number;
  orderDiscount: number;
  discountTotal: number;
  total: number;
  quantityTotal: number;
}

export class PricingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PricingError";
  }
}

export function assertWon(value: number, label: string, max = MAX_ORDER_TOTAL): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new PricingError(`${label}은(는) 0 이상의 정수여야 합니다.`);
  }
  if (value > max) {
    throw new PricingError(`${label}이(가) 허용 범위를 초과했습니다.`);
  }
}

export function assertQuantity(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_QUANTITY) {
    throw new PricingError(`수량은 1~${MAX_QUANTITY} 사이의 정수여야 합니다.`);
  }
}

/** Half-up rounding on integer won; percent is an integer so base*percent stays exact. */
export function percentOf(base: number, percent: number): number {
  return Math.floor((base * percent + 50) / 100);
}

export function resolveDiscount(base: number, discount: Discount | null | undefined, label: string): number {
  if (!discount || discount.value === 0) return 0;
  if (discount.type === "percent") {
    if (!Number.isInteger(discount.value) || discount.value < 0 || discount.value > 100) {
      throw new PricingError(`${label} 할인율은 0~100 사이의 정수여야 합니다.`);
    }
    return percentOf(base, discount.value);
  }
  assertWon(discount.value, `${label} 할인 금액`);
  if (discount.value > base) {
    throw new PricingError(`${label} 할인 금액이 결제 금액을 초과합니다.`);
  }
  return discount.value;
}

/**
 * Largest-remainder allocation: shares are proportional to weights and always sum to `amount`.
 * Ties go to the earlier line so the result is deterministic.
 */
export function allocate(amount: number, weights: number[]): number[] {
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  if (amount === 0 || totalWeight === 0) return weights.map(() => 0);
  const shares = weights.map((w) => Math.floor((amount * w) / totalWeight));
  let remainder = amount - shares.reduce((a, b) => a + b, 0);
  const order = weights
    .map((w, i) => ({ i, frac: (amount * w) % totalWeight }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remainder === 0) break;
    if (shares[i] < weights[i]) {
      shares[i] += 1;
      remainder -= 1;
    }
  }
  return shares;
}

export function priceOrder(lines: PricingLineInput[], orderDiscount?: Discount | null): PricingResult {
  const priced = lines.map((line, index) => {
    assertWon(line.unitPrice, `${index + 1}번째 항목 단가`, MAX_UNIT_PRICE);
    assertQuantity(line.quantity);
    const gross = line.unitPrice * line.quantity;
    const itemDiscount = resolveDiscount(gross, line.discount, `${index + 1}번째 항목`);
    return { gross, itemDiscount, afterItem: gross - itemDiscount };
  });

  const subtotal = priced.reduce((a, l) => a + l.gross, 0);
  const itemDiscountTotal = priced.reduce((a, l) => a + l.itemDiscount, 0);
  const afterItems = subtotal - itemDiscountTotal;
  const orderDiscountAmount = resolveDiscount(afterItems, orderDiscount, "주문 전체");
  const shares = allocate(
    orderDiscountAmount,
    priced.map((l) => l.afterItem),
  );

  const result: PricingResult = {
    lines: priced.map((l, i) => ({
      gross: l.gross,
      itemDiscount: l.itemDiscount,
      orderDiscountShare: shares[i],
      net: l.afterItem - shares[i],
    })),
    subtotal,
    itemDiscountTotal,
    orderDiscount: orderDiscountAmount,
    discountTotal: itemDiscountTotal + orderDiscountAmount,
    total: afterItems - orderDiscountAmount,
    quantityTotal: lines.reduce((a, l) => a + l.quantity, 0),
  };
  if (result.total > MAX_ORDER_TOTAL) {
    throw new PricingError("주문 금액이 허용 범위를 초과했습니다.");
  }
  return result;
}

/**
 * Refund value for `qty` units out of a line, based on what was actually charged.
 * Uses cumulative rounding so refunding a line in several parts never exceeds its net amount.
 */
export function refundValue(lineNet: number, lineQty: number, alreadyRefundedQty: number, qty: number): number {
  if (qty <= 0) return 0;
  const before = Math.floor((lineNet * alreadyRefundedQty) / lineQty);
  const after =
    alreadyRefundedQty + qty >= lineQty ? lineNet : Math.floor((lineNet * (alreadyRefundedQty + qty)) / lineQty);
  return after - before;
}

export function formatWon(value: number): string {
  return `${value.toLocaleString("ko-KR")}원`;
}
