import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { Client, TEST_PIN, loggedInSeller, productByCode, startServer } from "../helpers/server.ts";

type Server = Awaited<ReturnType<typeof startServer>>;
let srv: Server;
let seller: Client;
let display: Client;

beforeAll(async () => {
  srv = await startServer();
  seller = await loggedInSeller(srv.base);
  const pairing = await seller.ok(seller.post("/api/displays/pairing"));
  display = srv.client();
  const paired = await display.post("/api/display/pair", { code: pairing.code });
  expect(paired.status).toBe(200);
});

afterAll(async () => {
  await srv.close();
});

describe("seller authentication", () => {
  it("has no default PIN and refuses a second setup", async () => {
    const c = srv.client();
    const status = await c.ok(c.get("/api/auth/status"));
    expect(status.pinConfigured).toBe(true);
    expect((await c.post("/api/auth/setup", { pin: "1234" })).status).toBe(409);
  });

  it("blocks seller APIs without a session", async () => {
    const anon = srv.client();
    for (const url of ["/api/cart", "/api/orders", "/api/stats", "/api/settings", "/api/catalog", "/api/backup/export", "/api/integrity"]) {
      expect((await anon.get(url)).status, url).toBe(401);
    }
    expect((await anon.post("/api/cart/items", { productId: 1 })).status).toBe(401);
  });

  it("requires the CSRF token on writes", async () => {
    const noCsrf = new Client(srv.base);
    noCsrf.cookies = new Map(seller.cookies);
    const r = await noCsrf.post("/api/cart/clear");
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("CSRF");
  });

  it("rejects cross-origin writes", async () => {
    const r = await seller.req("POST", "/api/cart/clear", {}, { origin: "http://evil.example" });
    expect(r.status).toBe(403);
  });

  it("rate limits repeated wrong PINs", async () => {
    const c = srv.client();
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await c.post("/api/auth/login", { pin: "000000" })).status);
    expect(codes.slice(0, 4).every((s) => s === 401)).toBe(true);
    expect(codes[5]).toBe(429);
    // Correct PIN is still refused while the cooldown is active.
    expect((await c.post("/api/auth/login", { pin: TEST_PIN })).status).toBe(429);
    srv.ctx.auth.limiter.succeed({ key: "local:127.0.0.1", pool: null, ip: null });
  });

  it("locks the screen and blocks APIs until the PIN is entered", async () => {
    const c = await loggedInSeller(srv.base, false);
    await c.ok(c.post("/api/auth/lock"));
    expect((await c.get("/api/cart")).status).toBe(423);
    expect((await c.post("/api/auth/unlock", { pin: "999999" })).status).toBe(401);
    await c.ok(c.post("/api/auth/unlock", { pin: TEST_PIN }));
    expect((await c.get("/api/cart")).status).toBe(200);
  });

  it("stores the PIN only as a salted scrypt hash", () => {
    const row = srv.ctx.db.get<{ value: string }>("SELECT value FROM auth_secrets WHERE key = 'pin_hash'");
    expect(row?.value.startsWith("scrypt$")).toBe(true);
    expect(row?.value.includes(TEST_PIN)).toBe(false);
  });
});

describe("customer display is read-only", () => {
  it("can read display state", async () => {
    const r = await display.get("/api/display/state");
    expect(r.status).toBe(200);
    expect(r.body.branding.boothName).toBeTruthy();
  });

  it("cannot reach seller data or mutate anything", async () => {
    for (const url of ["/api/orders", "/api/stats", "/api/settings", "/api/cart", "/api/backups", "/api/exports/xlsx", "/api/displays"]) {
      expect((await display.get(url)).status, url).toBe(401);
    }
    expect((await display.post("/api/cart/items", { productId: 1 })).status).toBe(401);
    expect((await display.patch("/api/settings/account", { accountNo: "1111111111" })).status).toBe(401);
    expect((await display.post("/api/orders/1/refund", {})).status).toBe(401);
  });

  it("rejects a wrong pairing code", async () => {
    const c = srv.client();
    expect((await c.post("/api/display/pair", { code: "000000" })).status).toBe(401);
    expect((await c.get("/api/display/state")).status).toBe(401);
  });

  it("revoked display loses access", async () => {
    const pairing = await seller.ok(seller.post("/api/displays/pairing"));
    const d2 = srv.client();
    await d2.ok(d2.post("/api/display/pair", { code: pairing.code }));
    const list = await seller.ok(seller.get("/api/displays"));
    const session = list.displays[0];
    await seller.ok(seller.del(`/api/displays/${list.displays.find((d: any) => d.sessionId !== session.sessionId)?.sessionId ?? session.sessionId}`));
    const results = await Promise.all([display.get("/api/display/state"), d2.get("/api/display/state")]);
    expect(results.some((r) => r.status === 401)).toBe(true);
  });
});

describe("uploads", () => {
  it("rejects non-image files and re-encodes images to WebP", async () => {
    const catalog = await seller.ok(seller.get("/api/catalog"));
    const p = productByCode(catalog, "04");
    const bad = new FormData();
    bad.append("file", new Blob(["<script>alert(1)</script>"], { type: "image/png" }), "x.png");
    expect((await seller.req("POST", `/api/products/${p.id}/image`, bad)).status).toBe(400);

    const png = await sharp({ create: { width: 40, height: 30, channels: 4, background: "#ff0000" } }).png().toBuffer();
    const good = new FormData();
    good.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "a.png");
    const r = await seller.ok(seller.req("POST", `/api/products/${p.id}/image`, good));
    expect(r.imageUrl).toMatch(/^\/media\/products\/.+\.webp/);
    const img = await fetch(srv.base + r.imageUrl);
    expect(img.headers.get("content-type")).toBe("image/webp");
  });

  it("refuses media path traversal", async () => {
    const r = await fetch(`${srv.base}/media/products/..%2F..%2Fpos.sqlite`);
    expect(r.status).toBe(404);
  });

  it("refuses to accept the logo path via the settings API", async () => {
    expect((await seller.patch("/api/settings/booth", { logoPath: "../../etc/passwd" })).status).toBe(400);
  });
});

describe("settings audit", () => {
  it("records account changes with masked numbers", async () => {
    await seller.ok(seller.patch("/api/settings/account", { bankLabel: "신한은행", tossBank: "신한", accountNo: "110-222-333444", holder: "홍길동" }));
    const log = srv.ctx.db.get<{ after_json: string }>("SELECT after_json FROM audit_logs WHERE action = 'settings.account' ORDER BY id DESC LIMIT 1");
    expect(log?.after_json).toContain("********3444");
    expect(log?.after_json).not.toContain("110222333444");
  });
});
