import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { type Client, configureAccount, loggedInSeller, productByCode, startServer } from "../helpers/server.ts";

type Server = Awaited<ReturnType<typeof startServer>>;

let srv: Server;
let seller: Client;
let catalog: any;

const key = () => randomUUID().replaceAll("-", "");

async function addProduct(code: string, quantity = 1, variantIndex: number | null = null) {
  const p = productByCode(catalog, code);
  const variantId = variantIndex === null ? null : p.variants[variantIndex].id;
  return seller.ok(seller.post("/api/cart/items", { productId: p.id, variantId, quantity }));
}

async function checkout(method: "cash" | "transfer", extra: Record<string, unknown> = {}) {
  const cart = await seller.ok(seller.get("/api/cart"));
  return seller.ok(seller.post("/api/cart/checkout", { cartId: cart.id, cartVersion: cart.version, idempotencyKey: key(), paymentMethod: method, ...extra }));
}

async function stats() {
  return seller.ok(seller.get("/api/stats?range=all"));
}

beforeAll(async () => {
  srv = await startServer();
  seller = await loggedInSeller(srv.base);
  catalog = await seller.ok(seller.get("/api/catalog"));
});

afterAll(async () => {
  await srv.close();
});

describe("seed catalog", () => {
  it("contains the 20 listed products with exact prices plus 기타", () => {
    const expected: [string, string, number][] = [
      ["01", "후드 집업", 140_000],
      ["02", "니트 머플러", 80_000],
      ["03", "일러스트 엽서", 1_000],
      ["04", "18cm 아크릴 스탠드", 20_000],
      ["05", "가죽 카드지갑", 50_000],
      ["06", "캔버스 백팩", 60_000],
      ["07", "볼캡 (블랙)", 40_000],
      ["08", "볼캡 (베이지)", 40_000],
      ["09", "버킷햇", 40_000],
      ["10", "크로스백", 50_000],
      ["11", "머그컵", 30_000],
      ["12", "텀블러", 30_000],
      ["13", "레터링 에코백", 20_000],
      ["14", "보드게임 카드", 30_000],
      ["15", "랜덤 뱃지 3종", 4_000],
      ["16", "동물 조각 스티커", 1_000],
      ["17", "스탠딩 키링", 6_000],
      ["18", "틴케이스", 8_000],
      ["19", "캐릭터 스티커", 2_000],
      ["20", "데코 스티커 (2장)", 1_000],
    ];
    for (const [code, name, price] of expected) {
      const p = productByCode(catalog, code);
      expect(p.name).toBe(name);
      expect(p.price).toBe(price);
    }
    const custom = productByCode(catalog, "21");
    expect(custom.isCustom).toBe(true);
    expect(productByCode(catalog, "20").piecesPerUnit).toBe(2);
    expect(productByCode(catalog, "01").variants.map((v: any) => v.name)).toEqual(["네이비", "그레이", "아이보리"]);
    expect(productByCode(catalog, "13").variants).toHaveLength(4);
  });
});

describe("required calculation scenarios", () => {
  it("A — sale and later revision are not double counted", async () => {
    await addProduct("01");
    const withCards = await addProduct("03", 2);
    await seller.ok(seller.post("/api/cart/custom", { unitPrice: 3_500 }));
    const cart = await seller.ok(seller.patch("/api/cart", { orderDiscount: { type: "amount", value: 500 } }));
    expect(cart.total).toBe(145_000);
    expect(withCards.lines).toHaveLength(2);
    const { order } = await checkout("cash", { cashReceived: 150_000 });
    expect(order.total).toBe(145_000);
    expect(order.changeGiven).toBe(5_000);

    const before = await stats();
    const items = order.items.map((i: any) => ({
      fromItemId: i.id,
      unitPrice: i.unitPrice,
      quantity: i.productName === "일러스트 엽서" ? 3 : i.quantity,
      discount: i.discount,
    }));
    const revised = await seller.ok(
      seller.post(`/api/orders/${order.id}/revise`, {
        expectedVersion: order.version,
        items,
        orderDiscount: { type: "amount", value: 500 },
        paymentMethod: "cash",
        memo: "",
        reason: "엽서 수량 정정",
        settlement: "actual",
        settlementMethod: "cash",
      }),
    );
    expect(revised.total).toBe(146_000);
    expect(revised.revisions).toHaveLength(2);
    expect(revised.revisions[1].diff).toBe(1_000);
    const after = await stats();
    expect(after.summary.orderCount).toBe(before.summary.orderCount);
    expect(after.summary.netSales - before.summary.netSales).toBe(1_000);
    expect(after.reconciliation.ordersMatchProducts).toBe(true);
    expect(after.reconciliation.ledgerMatchesOrders).toBe(true);
  });

  it("B — partial refund", async () => {
    const before = await stats();
    await addProduct("11", 2);
    const { order } = await checkout("cash");
    expect(order.total).toBe(60_000);
    const refunded = await seller.ok(
      seller.post(`/api/orders/${order.id}/refund`, {
        expectedVersion: order.version,
        items: [{ orderItemId: order.items[0].id, quantity: 1 }],
        reason: "불량",
        returnMethod: "cash",
      }),
    );
    expect(refunded.refundedTotal).toBe(30_000);
    expect(refunded.refundedQuantity).toBe(1);
    expect(refunded.netTotal).toBe(30_000);
    expect(refunded.displayStatus).toBe("partially_refunded");
    const after = await stats();
    const p = after.products.find((x: any) => x.code === "11");
    const pb = before.products.find((x: any) => x.code === "11");
    expect(p.soldQty - pb.soldQty).toBe(2);
    expect(p.refundedQty - pb.refundedQty).toBe(1);
    expect(p.netQty - pb.netQty).toBe(1);
    expect(after.summary.netSales - before.summary.netSales).toBe(30_000);

    const again = await seller.post(`/api/orders/${order.id}/refund`, {
      expectedVersion: refunded.version,
      items: [{ orderItemId: order.items[0].id, quantity: 2 }],
      reason: "중복",
      returnMethod: "cash",
    });
    expect(again.status).toBe(400);
  });

  it("C — payment method correction keeps one order and moves the receipt", async () => {
    const before = await stats();
    await addProduct("05", 1, 0);
    const { order } = await checkout("cash");
    expect(order.total).toBe(50_000);
    const fixed = await seller.ok(
      seller.post(`/api/orders/${order.id}/payment-method`, { expectedVersion: order.version, paymentMethod: "transfer", reason: "잘못 기록" }),
    );
    expect(fixed.paymentMethod).toBe("transfer");
    expect(fixed.ledgerDiff).toBe(0);
    expect(fixed.revisions.map((r: any) => r.kind)).toEqual(["original", "payment_method"]);
    const after = await stats();
    const cash = (s: any) => s.methods.find((m: any) => m.method === "cash").netAmount;
    const transfer = (s: any) => s.methods.find((m: any) => m.method === "transfer").netAmount;
    expect(cash(after) - cash(before)).toBe(0);
    expect(transfer(after) - transfer(before)).toBe(50_000);
    expect(after.summary.orderCount - before.summary.orderCount).toBe(1);
  });

  it("D — repeated checkout creates exactly one order", async () => {
    const before = await stats();
    await addProduct("17");
    const cart = await seller.ok(seller.get("/api/cart"));
    const body = { cartId: cart.id, cartVersion: cart.version, idempotencyKey: key(), paymentMethod: "cash" };
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => seller.post("/api/cart/checkout", body)));
    const ok = results.filter((r) => r.status === 200);
    expect(ok.length).toBe(5);
    expect(new Set(ok.map((r) => r.body.order.id)).size).toBe(1);
    expect(ok.filter((r) => !r.body.replayed)).toHaveLength(1);
    // A different key for the same cart version must not create a second sale either.
    const retry = await seller.post("/api/cart/checkout", { ...body, idempotencyKey: key() });
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.order.id).toBe(ok[0].body.order.id);
    const after = await stats();
    expect(after.summary.orderCount - before.summary.orderCount).toBe(1);
  });

  it("F — sales unit vs component pieces", async () => {
    const before = await stats();
    await addProduct("20", 3);
    const { order } = await checkout("cash");
    expect(order.total).toBe(3_000);
    expect(order.items[0].quantity).toBe(3);
    expect(order.items[0].piecesPerUnit).toBe(2);
    const after = await stats();
    const p = after.products.find((x: any) => x.code === "20");
    const pb = before.products.find((x: any) => x.code === "20");
    expect(p.netQty - pb.netQty).toBe(3);
    expect(p.netPieces - pb.netPieces).toBe(6);
    expect(p.netSales - pb.netSales).toBe(3_000);
  });

  it("G — order discount allocation stays exact through partial refunds", async () => {
    await addProduct("04", 1);
    await addProduct("17", 3);
    await addProduct("19", 1);
    const cart = await seller.ok(seller.patch("/api/cart", { orderDiscount: { type: "amount", value: 1_001 } }));
    expect(cart.lines.reduce((a: number, l: any) => a + l.orderDiscountShare, 0)).toBe(1_001);
    expect(cart.total).toBe(20_000 + 18_000 + 2_000 - 1_001);
    const { order } = await checkout("transfer");
    const keyring = order.items.find((i: any) => i.productCode === "17");
    let detail = order;
    for (let i = 0; i < 3; i++) {
      detail = await seller.ok(
        seller.post(`/api/orders/${order.id}/refund`, {
          expectedVersion: detail.version,
          items: [{ orderItemId: keyring.id, quantity: 1 }],
          reason: "부분 환불",
          returnMethod: "transfer",
        }),
      );
    }
    const line = detail.items.find((i: any) => i.id === keyring.id);
    expect(line.refundedAmount).toBe(line.net);
    expect(detail.netTotal).toBe(detail.total - line.net);
    expect(detail.ledgerDiff).toBe(0);
    const s = await stats();
    expect(s.reconciliation.ordersMatchProducts).toBe(true);
  });

  it("I — revision followed by refund is not double deducted", async () => {
    const before = await stats();
    await addProduct("12", 1);
    const { order } = await checkout("cash");
    const revised = await seller.ok(
      seller.post(`/api/orders/${order.id}/revise`, {
        expectedVersion: order.version,
        items: [{ fromItemId: order.items[0].id, unitPrice: 30_000, quantity: 3 }],
        orderDiscount: { type: "percent", value: 10 },
        paymentMethod: "cash",
        memo: "",
        reason: "수량 추가",
        settlement: "actual",
        settlementMethod: "cash",
      }),
    );
    expect(revised.total).toBe(81_000);
    const refunded = await seller.ok(
      seller.post(`/api/orders/${order.id}/refund`, {
        expectedVersion: revised.version,
        items: [{ orderItemId: revised.items[0].id, quantity: 1 }],
        reason: "1개 반품",
        returnMethod: "cash",
      }),
    );
    expect(refunded.refundedTotal).toBe(27_000);
    expect(refunded.netTotal).toBe(54_000);
    expect(refunded.ledgerDiff).toBe(0);
    const blocked = await seller.post(`/api/orders/${order.id}/revise`, {
      expectedVersion: refunded.version,
      items: [{ fromItemId: revised.items[0].id, unitPrice: 30_000, quantity: 1 }],
      orderDiscount: null,
      paymentMethod: "cash",
      memo: "",
      reason: "",
      settlement: "correction",
    });
    expect(blocked.status).toBe(409);
    const after = await stats();
    expect(after.summary.netSales - before.summary.netSales).toBe(54_000);
    expect(after.reconciliation.ledgerMatchesOrders).toBe(true);
  });

  it("correction revision rewrites receipts; unsettled revision shows as an explained difference", async () => {
    await addProduct("14", 1);
    const { order } = await checkout("transfer");
    const corrected = await seller.ok(
      seller.post(`/api/orders/${order.id}/revise`, {
        expectedVersion: order.version,
        items: [{ fromItemId: order.items[0].id, unitPrice: 25_000, quantity: 1 }],
        orderDiscount: null,
        paymentMethod: "transfer",
        memo: "",
        reason: "가격 입력 오류",
        settlement: "correction",
      }),
    );
    expect(corrected.total).toBe(25_000);
    expect(corrected.ledgerDiff).toBe(0);
    const unsettled = await seller.ok(
      seller.post(`/api/orders/${order.id}/revise`, {
        expectedVersion: corrected.version,
        items: [{ fromItemId: corrected.items[0].id, unitPrice: 30_000, quantity: 1 }],
        orderDiscount: null,
        paymentMethod: "transfer",
        memo: "",
        reason: "추가 입금 대기",
        settlement: "unsettled",
      }),
    );
    expect(unsettled.ledgerDiff).toBe(-5_000);
    const s = await stats();
    expect(s.reconciliation.ledgerMatchesOrders).toBe(false);
    const diff = s.reconciliation.diffs.find((d: any) => d.orderId === order.id);
    expect(diff.diff).toBe(-5_000);
    expect(diff.reasons.join(" ")).toContain("미정산");
    const settled = await seller.ok(
      seller.post(`/api/orders/${order.id}/payments`, {
        expectedVersion: unsettled.version,
        direction: "in",
        method: "transfer",
        amount: 5_000,
        reason: "추가 입금 확인",
      }),
    );
    expect(settled.ledgerDiff).toBe(0);
    const s2 = await stats();
    expect(s2.reconciliation.ledgerMatchesOrders).toBe(true);
  });

  it("cancel with return vs entry-error void", async () => {
    const before = await stats();
    await addProduct("18", 1);
    const a = (await checkout("cash")).order;
    const cancelled = await seller.ok(seller.post(`/api/orders/${a.id}/cancel`, { expectedVersion: a.version, reason: "고객 변심", returnMethod: "cash" }));
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.netTotal).toBe(0);
    expect(cancelled.ledgerNet).toBe(0);

    await addProduct("18", 1);
    const b = (await checkout("transfer")).order;
    const voided = await seller.ok(seller.post(`/api/orders/${b.id}/cancel`, { expectedVersion: b.version, reason: "잘못 등록", returnMethod: "void" }));
    expect(voided.ledgerNet).toBe(0);
    expect(voided.payments.every((p: any) => p.voidedAt)).toBe(true);

    const noReturn = await seller.post(`/api/orders/${b.id}/cancel`, { expectedVersion: voided.version, reason: "x", returnMethod: "cash" });
    expect(noReturn.status).toBe(400);

    const after = await stats();
    expect(after.summary.netSales).toBe(before.summary.netSales);
    expect(after.summary.cancelledCount - before.summary.cancelledCount).toBe(2);
    expect(after.reconciliation.ledgerMatchesOrders).toBe(before.reconciliation.ledgerMatchesOrders);
  });

  it("order numbers continue after a gap in the day's sequence", async () => {
    await addProduct("03", 1);
    const a = (await checkout("cash")).order;
    const [prefix, seq] = a.orderNo.split("-");
    srv.ctx.db.run("UPDATE orders SET order_no = ? WHERE id = ?", `${prefix}-${String(Number(seq) + 5).padStart(3, "0")}`, a.id);
    await addProduct("03", 1);
    const b = (await checkout("cash")).order;
    expect(b.orderNo).toBe(`${prefix}-${String(Number(seq) + 6).padStart(3, "0")}`);
  });

  it("concurrent edits on the same order are rejected by version check", async () => {
    await addProduct("09", 1);
    const { order } = await checkout("cash");
    const first = await seller.post(`/api/orders/${order.id}/memo`, { expectedVersion: order.version, memo: "첫 번째" });
    expect(first.status).toBe(200);
    const stale = await seller.post(`/api/orders/${order.id}/memo`, { expectedVersion: order.version, memo: "두 번째" });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("ORDER_VERSION_MISMATCH");
  });

  it("price changes in the catalog do not rewrite past orders", async () => {
    await addProduct("10", 1);
    const { order } = await checkout("cash");
    const p = productByCode(catalog, "10");
    await seller.ok(seller.patch(`/api/products/${p.id}`, { price: 55_000 }));
    const again = await seller.ok(seller.get(`/api/orders/${order.id}`));
    expect(again.items[0].unitPrice).toBe(50_000);
    await seller.ok(seller.patch(`/api/products/${p.id}`, { price: 50_000 }));
  });
});

describe("Toss QR follows the server-side total", () => {
  it("H/J/K — amount updates with every change, clears on checkout and hides for cash", async () => {
    await configureAccount(seller);
    await seller.ok(seller.post("/api/cart/clear"));
    const p03 = productByCode(catalog, "03");
    const p11 = productByCode(catalog, "11");
    await seller.ok(seller.post("/api/cart/items", { productId: p03.id, quantity: 2 }));
    let cart = await seller.ok(seller.post("/api/cart/items", { productId: p11.id }));
    cart = await seller.ok(seller.patch("/api/cart", { paymentMethod: "transfer" }));
    expect(cart.total).toBe(32_000);
    expect(cart.transfer.deepLink).toBe(
      `supertoss://send?bank=${encodeURIComponent("카카오")}&accountNo=0000123456789&amount=32000&origin=qr`,
    );
    cart = await seller.ok(seller.patch("/api/cart", { orderDiscount: { type: "amount", value: 2_000 } }));
    expect(new URL(cart.transfer.deepLink).searchParams.get("amount")).toBe("30000");

    let display = await seller.ok(seller.get("/api/display/state"));
    expect(display.cart.total).toBe(30_000);
    expect(new URL(display.cart.transfer.deepLink).searchParams.get("amount")).toBe("30000");

    cart = await seller.ok(seller.patch("/api/cart", { paymentMethod: "cash" }));
    display = await seller.ok(seller.get("/api/display/state"));
    expect(display.cart.transfer).toBeNull();

    cart = await seller.ok(seller.patch("/api/cart", { paymentMethod: "transfer" }));
    display = await seller.ok(seller.get("/api/display/state"));
    expect(new URL(display.cart.transfer.deepLink).searchParams.get("amount")).toBe("30000");

    // J — after checkout the next order must not show the previous QR
    await seller.ok(seller.post("/api/cart/clear"));
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "01").id }));
    await seller.ok(seller.patch("/api/cart", { paymentMethod: "transfer" }));
    const c1 = await seller.ok(seller.get("/api/cart"));
    expect(new URL(c1.transfer.deepLink).searchParams.get("amount")).toBe("140000");
    await seller.ok(seller.post("/api/cart/checkout", { cartId: c1.id, cartVersion: c1.version, idempotencyKey: key(), paymentMethod: "transfer" }));
    display = await seller.ok(seller.get("/api/display/state"));
    expect(display.mode).toBe("thanks");
    expect(display.cart).toBeNull();
    expect(display.thanks.total).toBe(140_000);
    await seller.ok(seller.post("/api/cart/items", { productId: p03.id }));
    cart = await seller.ok(seller.patch("/api/cart", { paymentMethod: "transfer" }));
    display = await seller.ok(seller.get("/api/display/state"));
    expect(display.mode).toBe("cart");
    expect(new URL(display.cart.transfer.deepLink).searchParams.get("amount")).toBe("1000");
    await seller.ok(seller.post("/api/cart/clear"));
  });

  it("does not produce a QR without valid account info", async () => {
    await seller.ok(seller.patch("/api/settings/account", { accountNo: "" }));
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id }));
    const cart = await seller.ok(seller.patch("/api/cart", { paymentMethod: "transfer" }));
    expect(cart.transfer?.deepLink ?? null).toBeNull();
    await seller.ok(seller.post("/api/cart/clear"));
    await configureAccount(seller);
  });

  it("amount can be switched off and the account number keeps leading zeros", async () => {
    await seller.ok(seller.patch("/api/settings/account", { includeAmount: false, accountNo: "012-3456-789" }));
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id }));
    const cart = await seller.ok(seller.patch("/api/cart", { paymentMethod: "transfer" }));
    const url = new URL(cart.transfer.deepLink);
    expect(url.searchParams.has("amount")).toBe(false);
    expect(url.searchParams.get("accountNo")).toBe("0123456789");
    await seller.ok(seller.patch("/api/settings/account", { includeAmount: true }));
    await seller.ok(seller.post("/api/cart/clear"));
    await configureAccount(seller);
  });
});

describe("cart behaviour", () => {
  it("repeated taps increment quantity; different price creates a separate line", async () => {
    await seller.ok(seller.post("/api/cart/clear"));
    const p = productByCode(catalog, "17");
    await seller.ok(seller.post("/api/cart/items", { productId: p.id }));
    let cart = await seller.ok(seller.post("/api/cart/items", { productId: p.id }));
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0].quantity).toBe(2);
    cart = await seller.ok(seller.patch(`/api/cart/items/${cart.lines[0].id}`, { unitPrice: 5_000 }));
    cart = await seller.ok(seller.post("/api/cart/items", { productId: p.id }));
    expect(cart.lines).toHaveLength(2);
    expect(cart.total).toBe(5_000 * 2 + 6_000);
  });

  it("supports multiple distinct custom items without creating products", async () => {
    await seller.ok(seller.post("/api/cart/clear"));
    await seller.ok(seller.post("/api/cart/custom", { name: "추가 액세서리", unitPrice: 3_500 }));
    const cart = await seller.ok(seller.post("/api/cart/custom", { name: "현장 판매 상품", unitPrice: 12_000, quantity: 2 }));
    expect(cart.lines).toHaveLength(2);
    expect(cart.total).toBe(27_500);
    const after = await seller.ok(seller.get("/api/catalog"));
    expect(after.products.length).toBe(catalog.products.length);
    await seller.ok(seller.post("/api/cart/clear"));
  });

  it("rejects invalid amounts", async () => {
    const p = productByCode(catalog, "03");
    expect((await seller.post("/api/cart/items", { productId: p.id, quantity: 0 })).status).toBe(400);
    expect((await seller.post("/api/cart/items", { productId: p.id, quantity: 1.5 })).status).toBe(400);
    expect((await seller.post("/api/cart/custom", { unitPrice: -100 })).status).toBe(400);
    expect((await seller.post("/api/cart/custom", { unitPrice: 999_999_999 })).status).toBe(400);
    await seller.ok(seller.post("/api/cart/items", { productId: p.id }));
    expect((await seller.patch("/api/cart", { orderDiscount: { type: "amount", value: 5_000 } })).status).toBe(400);
    expect((await seller.patch("/api/cart", { orderDiscount: { type: "percent", value: 150 } })).status).toBe(400);
    await seller.ok(seller.post("/api/cart/clear"));
  });

  it("stale cart version cannot be checked out", async () => {
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id }));
    const cart = await seller.ok(seller.get("/api/cart"));
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id }));
    const r = await seller.post("/api/cart/checkout", { cartId: cart.id, cartVersion: cart.version, idempotencyKey: key(), paymentMethod: "cash" });
    expect(r.status).toBe(409);
    await seller.ok(seller.post("/api/cart/clear"));
  });

  it("holds and resumes an unfinished order", async () => {
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "04").id }));
    const empty = await seller.ok(seller.post("/api/cart/hold", { label: "파란 옷 손님" }));
    expect(empty.lines).toHaveLength(0);
    const held = await seller.ok(seller.get("/api/cart/held"));
    expect(held[0].label).toBe("파란 옷 손님");
    const resumed = await seller.ok(seller.post(`/api/cart/held/${held[0].id}/resume`));
    expect(resumed.total).toBe(20_000);
    await seller.ok(seller.post("/api/cart/clear"));
  });

  it("insufficient cash is refused", async () => {
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "04").id }));
    const cart = await seller.ok(seller.get("/api/cart"));
    const r = await seller.post("/api/cart/checkout", {
      cartId: cart.id,
      cartVersion: cart.version,
      idempotencyKey: key(),
      paymentMethod: "cash",
      cashReceived: 10_000,
    });
    expect(r.status).toBe(400);
    await seller.ok(seller.post("/api/cart/clear"));
  });
});

describe("integrity", () => {
  it("passes structural and invariant checks after all scenarios", async () => {
    const report = await seller.ok(seller.get("/api/integrity"));
    expect(report.invariants).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
