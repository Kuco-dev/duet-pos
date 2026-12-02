import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { type Client, TEST_PIN, configureAccount, loggedInSeller, productByCode, startServer } from "../helpers/server.ts";

type Server = Awaited<ReturnType<typeof startServer>>;
let srv: Server;
let seller: Client;
let catalog: any;

async function sell(items: [string, number, number?][], method: "cash" | "transfer", discount?: any) {
  for (const [code, qty, vIdx] of items) {
    const p = productByCode(catalog, code);
    await seller.ok(seller.post("/api/cart/items", { productId: p.id, quantity: qty, variantId: vIdx === undefined ? null : p.variants[vIdx].id }));
  }
  if (discount) await seller.ok(seller.patch("/api/cart", { orderDiscount: discount }));
  const cart = await seller.ok(seller.get("/api/cart"));
  return (
    await seller.ok(
      seller.post("/api/cart/checkout", { cartId: cart.id, cartVersion: cart.version, idempotencyKey: randomUUID().replaceAll("-", ""), paymentMethod: method }),
    )
  ).order;
}

beforeAll(async () => {
  srv = await startServer();
  seller = await loggedInSeller(srv.base);
  await configureAccount(seller);
  catalog = await seller.ok(seller.get("/api/catalog"));
  await sell([["01", 1, 0], ["03", 2]], "transfer", { type: "amount", value: 500 });
  const o = await sell([["13", 2, 1], ["16", 3, 0]], "cash");
  await seller.ok(
    seller.post(`/api/orders/${o.id}/refund`, { expectedVersion: o.version, items: [{ orderItemId: o.items[0].id, quantity: 1 }], reason: "교환", returnMethod: "cash" }),
  );
  await seller.ok(seller.post("/api/cart/custom", { name: "=HYPERLINK(\"http://x\")", unitPrice: 4_000 }));
  const cart = await seller.ok(seller.get("/api/cart"));
  await seller.ok(
    seller.post("/api/cart/checkout", { cartId: cart.id, cartVersion: cart.version, idempotencyKey: randomUUID().replaceAll("-", ""), paymentMethod: "cash" }),
  );
});

afterAll(async () => {
  await srv.close();
});

describe("exports", () => {
  it("CSV has BOM, neutralised formulas and totals that match stats", async () => {
    const stats = await seller.ok(seller.get("/api/stats?range=all"));
    const res = await fetch(`${srv.base}/api/exports/csv/orders?range=all`, { headers: { cookie: seller.cookieHeader() } });
    const buf = Buffer.from(await res.arrayBuffer());
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = buf.toString("utf8").slice(1);
    const rows = text.trim().split("\r\n");
    const header = rows[0].split(",");
    const netIdx = header.indexOf("순매출");
    const sum = rows.slice(1).reduce((a, r) => a + Number(r.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, ""))[netIdx]), 0);
    expect(sum).toBe(stats.summary.netSales);

    const custom = await fetch(`${srv.base}/api/exports/csv/custom?range=all`, { headers: { cookie: seller.cookieHeader() } });
    const ctext = await custom.text();
    expect(ctext).toContain(`"'=HYPERLINK(""http://x"")"`);
  });

  it("Excel workbook has the required sheets with numeric cells", async () => {
    const res = await fetch(`${srv.base}/api/exports/xlsx?range=all`, { headers: { cookie: seller.cookieHeader() } });
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as any);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "정산 요약",
      "전체 판매 내역",
      "주문별 상품 상세",
      "상품별 통계",
      "옵션별 통계",
      "결제수단별 통계",
      "기타 상품 내역",
      "할인 및 환불 내역",
      "주문 변경 이력",
    ]);
    const stats = await seller.ok(seller.get("/api/stats?range=all"));
    const summary = wb.getWorksheet("정산 요약")!;
    let net: unknown = null;
    summary.eachRow((row) => {
      if (row.getCell(1).value === "최종 순매출") net = row.getCell(2).value;
    });
    expect(net).toBe(stats.summary.netSales);
    const products = wb.getWorksheet("상품별 통계")!;
    const totalRow = products.getRow(products.rowCount);
    expect(totalRow.getCell(1).value).toBe("합계");
    expect(typeof totalRow.getCell(11).value).toBe("number");
    expect(totalRow.getCell(11).value).toBe(stats.summary.netSales);
    expect(products.getRow(1).getCell(1).value).toBe("상품 번호");
    expect(products.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
  });

  it("stats: variants, custom items, unsold products and reconciliation", async () => {
    const s = await seller.ok(seller.get("/api/stats?range=all"));
    const sign = s.variants.filter((v: any) => v.productName === "레터링 에코백");
    expect(sign.find((v: any) => v.variantName === "Hello — 파랑").netQty).toBe(1);
    expect(s.custom.items[0].name).toBe('=HYPERLINK("http://x")');
    expect(s.unsold.some((p: any) => p.code === "02")).toBe(true);
    expect(s.reconciliation.ordersMatchProducts).toBe(true);
    expect(s.reconciliation.ledgerMatchesOrders).toBe(true);
    expect(s.topBySales[0].code).toBe("01");
    const today = await seller.ok(seller.get("/api/stats?range=today"));
    expect(today.summary.netSales).toBe(s.summary.netSales);
    const yesterday = await seller.ok(seller.get("/api/stats?range=yesterday"));
    expect(yesterday.summary.orderCount).toBe(0);
  });
});

describe("backup and restore", () => {
  it("snapshot backups are verified SQLite files", async () => {
    const info = await seller.ok(seller.post("/api/backups"));
    expect(info.kind).toBe("manual");
    expect(fs.existsSync(path.join(srv.ctx.config.backupDir, info.name))).toBe(true);
    const list = await seller.ok(seller.get("/api/backups"));
    expect(list.files.some((f: any) => f.name === info.name)).toBe(true);
  });

  it("round-trips through JSON export and restore, and rejects corrupted files", async () => {
    const res = await fetch(`${srv.base}/api/backup/export`, { headers: { cookie: seller.cookieHeader() } });
    const json = await res.json();
    expect(json.format).toBe("duet-pos-backup");
    expect(json.containsAccountInfo).toBe(true);
    expect(JSON.stringify(json)).not.toContain("pin_hash");
    const before = await seller.ok(seller.get("/api/stats?range=all"));

    // Add a sale that the restore should roll back.
    await sell([["06", 1]], "cash");
    expect((await seller.ok(seller.get("/api/stats?range=all"))).summary.orderCount).toBe(before.summary.orderCount + 1);

    const corrupt = structuredClone(json);
    corrupt.tables.orders[0].total += 1;
    corrupt.tables.orders[0].subtotal += 1;
    const fd1 = new FormData();
    fd1.append("file", new Blob([JSON.stringify(corrupt)], { type: "application/json" }), "bad.json");
    const bad = await seller.req("POST", "/api/backup/restore", fd1);
    expect(bad.status).toBe(422);
    expect((await seller.ok(seller.get("/api/stats?range=all"))).summary.orderCount).toBe(before.summary.orderCount + 1);

    const fd0 = new FormData();
    fd0.append("file", new Blob(["{not json"], { type: "application/json" }), "x.json");
    expect((await seller.req("POST", "/api/backup/restore", fd0)).status).toBe(400);

    const fdp = new FormData();
    fdp.append("file", new Blob([JSON.stringify(json)], { type: "application/json" }), "ok.json");
    const preview = await seller.ok(seller.req("POST", "/api/backup/preview", fdp));
    expect(preview.counts.orders).toBe(before.summary.orderCount);

    const fd2 = new FormData();
    fd2.append("file", new Blob([JSON.stringify(json)], { type: "application/json" }), "ok.json");
    const restored = await seller.ok(seller.req("POST", "/api/backup/restore", fd2));
    expect(restored.report.ok).toBe(true);
    expect(restored.preRestoreBackup).toMatch(/^pos-pre-restore-/);
    const after = await seller.ok(seller.get("/api/stats?range=all"));
    expect(after.summary).toEqual(before.summary);
    // Session survives a restore (auth tables are not part of backups).
    expect((await seller.get("/api/cart")).status).toBe(200);
  });
});

describe("restart durability", () => {
  it("keeps sales, settings and the open cart across a server restart", async () => {
    const dir = srv.dir;
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "17").id, quantity: 2 }));
    const before = await seller.ok(seller.get("/api/stats?range=all"));
    await srv.close(false);

    srv = await startServer(dir);
    seller = await loggedInSeller(srv.base, false);
    const after = await seller.ok(seller.get("/api/stats?range=all"));
    expect(after.summary).toEqual(before.summary);
    const cart = await seller.ok(seller.get("/api/cart"));
    expect(cart.total).toBe(12_000);
    const settings = await seller.ok(seller.get("/api/settings"));
    expect(settings.account.tossBank).toBe("카카오");
    expect(TEST_PIN).toBeTruthy();
  });

  it("re-running the seed does not reset edited products", async () => {
    const p = productByCode(catalog, "04");
    await seller.ok(seller.patch(`/api/products/${p.id}`, { name: "아크릴 스탠드 (수정)" }));
    const dir = srv.dir;
    await srv.close(false);
    srv = await startServer(dir);
    seller = await loggedInSeller(srv.base, false);
    const c = await seller.ok(seller.get("/api/catalog"));
    expect(productByCode(c, "04").name).toBe("아크릴 스탠드 (수정)");
    expect(c.products).toHaveLength(catalog.products.length);
  });
});
