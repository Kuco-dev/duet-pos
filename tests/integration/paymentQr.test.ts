import { afterAll, beforeAll, describe, expect, it } from "vitest";
import QRCode from "qrcode";
import { type Client, loggedInSeller, productByCode, startServer } from "../helpers/server.ts";

type Server = Awaited<ReturnType<typeof startServer>>;
let srv: Server;
let seller: Client;
let catalog: any;

// Dummy payloads only: not real accounts or KakaoPay codes.
const KAKAO_LINK = "https://qr.kakaopay.com/TESTONLY0000000000000000";
const TOSS_LINK = `supertoss://send?amount=0&bank=${encodeURIComponent("토스뱅크")}&accountNo=000012345678&origin=qr`;

async function qrPng(text: string): Promise<Blob> {
  const buf = await QRCode.toBuffer(text, { margin: 4, scale: 8 });
  return new Blob([new Uint8Array(buf)], { type: "image/png" });
}

async function upload(blob: Blob) {
  const fd = new FormData();
  fd.append("file", blob, "qr.png");
  return seller.req("POST", "/api/settings/payment-qr", fd);
}

beforeAll(async () => {
  srv = await startServer();
  seller = await loggedInSeller(srv.base);
  catalog = await seller.ok(seller.get("/api/catalog"));
});

afterAll(async () => {
  await srv.close();
});

describe("payment QR upload", () => {
  it("rejects images that are not a KakaoPay or Toss QR", async () => {
    expect((await upload(await qrPng("https://example.com/not-a-payment"))).status).toBe(400);
    expect((await upload(new Blob(["not an image"], { type: "image/png" }))).status).toBe(400);
  });

  it("does not allow setting the KakaoPay path through the settings PATCH", async () => {
    expect((await seller.patch("/api/settings/account", { kakaoPayQrPath: "branding/x.webp" })).status).toBe(400);
  });

  it("shows transfer info on the display with only a KakaoPay QR configured", async () => {
    const r = await upload(await qrPng(KAKAO_LINK));
    expect(r.status).toBe(200);
    expect(r.body.kind).toBe("kakaopay");
    expect(r.body.settings.account.kakaoPayQrLink).toBe(KAKAO_LINK);

    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id, quantity: 2 }));
    await seller.ok(seller.patch("/api/cart", { paymentMethod: "transfer" }));
    const state = await seller.ok(seller.get("/api/display/state"));
    expect(state.mode).toBe("cart");
    expect(state.cart.total).toBe(2_000);
    expect(state.cart.transfer.kakaoPayQrUrl).toMatch(/^\/media\/branding\/kakaopay-.+\.webp/);
    expect(state.cart.transfer.deepLink).toBeNull();
    const img = await fetch(srv.base + state.cart.transfer.kakaoPayQrUrl);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/webp");
  });

  it("fills the Toss account from a Toss QR image and the display gets both QRs with the live amount", async () => {
    const r = await upload(await qrPng(TOSS_LINK));
    expect(r.status).toBe(200);
    expect(r.body.kind).toBe("toss");
    expect(r.body.settings.account.tossBank).toBe("토스뱅크");
    expect(r.body.settings.account.accountNo).toBe("000012345678");
    expect(r.body.settings.account.bankLabel).toBe("토스뱅크");

    const state = await seller.ok(seller.get("/api/display/state"));
    expect(state.cart.transfer.accountNo).toBe("000012345678");
    expect(state.cart.transfer.showAccountInfo).toBe(true);
    expect(new URL(state.cart.transfer.deepLink).searchParams.get("amount")).toBe("2000");
    expect(state.cart.transfer.kakaoPayQrUrl).not.toBeNull();

    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "11").id }));
    const next = await seller.ok(seller.get("/api/display/state"));
    expect(new URL(next.cart.transfer.deepLink).searchParams.get("amount")).toBe("32000");
  });

  it("hides the KakaoPay QR when turned off in display settings and after removal", async () => {
    await seller.ok(seller.patch("/api/settings/display", { showKakaoPayQr: false }));
    expect((await seller.ok(seller.get("/api/display/state"))).cart.transfer.kakaoPayQrUrl).toBeNull();
    await seller.ok(seller.patch("/api/settings/display", { showKakaoPayQr: true }));
    await seller.ok(seller.del("/api/settings/payment-qr/kakaopay"));
    expect((await seller.ok(seller.get("/api/display/state"))).cart.transfer.kakaoPayQrUrl).toBeNull();
  });

  it("display session cannot upload payment QRs", async () => {
    const pairing = await seller.ok(seller.post("/api/displays/pairing"));
    const d = srv.client();
    await d.ok(d.post("/api/display/pair", { code: pairing.code }));
    const fd = new FormData();
    fd.append("file", await qrPng(KAKAO_LINK), "qr.png");
    expect((await d.req("POST", "/api/settings/payment-qr", fd)).status).toBe(401);
  });
});
