import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import QRCode from "qrcode";
import sharp from "sharp";
import WebSocket from "ws";
import { type Client, TEST_PIN, loggedInSeller, productByCode, startServer } from "../helpers/server.ts";
import { safeHost } from "../../server/services/network.ts";

type Server = Awaited<ReturnType<typeof startServer>>;
let srv: Server;
let seller: Client;
let catalog: any;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  srv = await startServer();
  seller = await loggedInSeller(srv.base);
  catalog = await seller.ok(seller.get("/api/catalog"));
});

afterAll(async () => {
  await srv.close();
});

function liveSocket(c: Client) {
  const ws = new WebSocket(srv.base.replace("http", "ws") + "/ws/seller", { headers: { cookie: c.cookieHeader() } });
  const state = { types: [] as string[], closed: null as number | null };
  ws.on("message", (raw) => state.types.push(JSON.parse(String(raw)).type));
  ws.on("close", (code) => (state.closed = code));
  ws.on("error", () => {});
  return { ws, state, opened: new Promise<void>((resolve) => ws.once("open", () => resolve())) };
}

async function until(cond: () => boolean, ms = 3_000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(20);
  return cond();
}

/** fetch() does not let a caller choose the Host header, so these requests are written by hand. */
function rawGet(port: number, pathName: string, headers: Record<string, string>) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathName, method: "GET", headers }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

function restoreForm(json: unknown) {
  const fd = new FormData();
  fd.append("file", new Blob([JSON.stringify(json)], { type: "application/json" }), "backup.json");
  return fd;
}

describe("live connections follow the session", () => {
  it("closes the socket of a locked screen and sends it nothing more", async () => {
    const other = await loggedInSeller(srv.base, false);
    const sock = liveSocket(other);
    await sock.opened;
    await until(() => sock.state.types.includes("cart.updated"));

    await other.ok(other.post("/api/auth/lock"));
    expect(await until(() => sock.state.closed !== null)).toBe(true);
    expect(sock.state.closed).toBe(4001);

    const seen = sock.state.types.length;
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id }));
    await sleep(150);
    expect(sock.state.types.length).toBe(seen);
    await seller.ok(seller.post("/api/cart/clear"));
  });

  it("closes the sockets of devices signed out by a PIN change", async () => {
    const other = await loggedInSeller(srv.base, false);
    const sock = liveSocket(other);
    const mine = liveSocket(seller);
    await Promise.all([sock.opened, mine.opened]);

    const newPin = "731946";
    await seller.ok(seller.post("/api/auth/change-pin", { currentPin: TEST_PIN, newPin }));
    expect(await until(() => sock.state.closed !== null)).toBe(true);
    expect(sock.state.closed).toBe(4001);
    expect((await other.get("/api/cart")).status).toBe(401);
    // The device that changed the PIN stays connected.
    expect(mine.state.closed).toBeNull();
    mine.ws.close();
    await seller.ok(seller.post("/api/auth/change-pin", { currentPin: newPin, newPin: TEST_PIN }));
  });

  it("stops sending to a session revoked behind the hub's back", async () => {
    const other = await loggedInSeller(srv.base, false);
    const sock = liveSocket(other);
    await sock.opened;
    await until(() => sock.state.types.includes("cart.updated"));
    const session = srv.ctx.auth.sellerSession(other.cookies.get("pos_seller"))!;
    srv.ctx.auth.revokeSeller(session.id);

    sock.state.types.length = 0;
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id }));
    expect(await until(() => sock.state.closed !== null)).toBe(true);
    expect(sock.state.types).not.toContain("cart.updated");
    await seller.ok(seller.post("/api/cart/clear"));
  });
});

describe("database snapshots carry no credentials", () => {
  const credentialRows = (file: string) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c;
      return { secrets: count("auth_secrets"), sessions: count("auth_sessions"), displays: count("display_sessions"), products: count("products") };
    } finally {
      db.close();
    }
  };

  it("removes the PIN hash and sessions from a new snapshot and keeps the sales data", async () => {
    const pairing = await seller.ok(seller.post("/api/displays/pairing"));
    await srv.client().post("/api/display/pair", { code: pairing.code });
    const info = await seller.ok(seller.post("/api/backups"));
    const file = path.join(srv.ctx.config.backupDir, info.name);
    const rows = credentialRows(file);
    expect(rows).toMatchObject({ secrets: 0, sessions: 0, displays: 0 });
    expect(rows.products).toBeGreaterThan(0);

    const bytes = fs.readFileSync(file);
    expect(bytes.includes(Buffer.from("scrypt$"))).toBe(false);
    expect(bytes.includes(Buffer.from(seller.csrf!))).toBe(false);
    expect(fs.readdirSync(srv.ctx.config.backupDir).filter((f) => !f.endsWith(".sqlite"))).toEqual([]);
    // The live database is untouched.
    expect((await seller.get("/api/cart")).status).toBe(200);
  });

  it("cleans snapshots written by earlier versions and keeps their file time", async () => {
    const old = path.join(srv.ctx.config.backupDir, "pos-auto-20261130-101000-old1.sqlite");
    await sqliteBackup(srv.ctx.db.raw, old);
    const stamp = new Date("2026-11-30T10:10:00Z");
    fs.utimesSync(old, stamp, stamp);
    expect(credentialRows(old).secrets).toBe(1);

    expect(srv.ctx.backup.scrubExisting()).toBe(1);
    const rows = credentialRows(old);
    expect(rows).toMatchObject({ secrets: 0, sessions: 0, displays: 0 });
    expect(rows.products).toBeGreaterThan(0);
    expect(fs.statSync(old).mtime.getTime()).toBe(stamp.getTime());
    expect(fs.readFileSync(old).includes(Buffer.from("scrypt$"))).toBe(false);
    expect(srv.ctx.backup.scrubExisting()).toBe(0);
    expect(srv.ctx.backup.lastError).toBeNull();
  });
});

describe("restore accepts only real images", () => {
  let json: any;
  const mediaFiles = () => fs.readdirSync(path.join(srv.ctx.config.mediaDir, "products"), { withFileTypes: true }).map((f) => f.name);

  beforeAll(async () => {
    const res = await fetch(`${srv.base}/api/backup/export?media=0`, { headers: { cookie: seller.cookieHeader() } });
    json = await res.json();
    fs.mkdirSync(path.join(srv.ctx.config.mediaDir, "products"), { recursive: true });
  });

  it("refuses files that are not images, and values that are not text", async () => {
    const before = mediaFiles();
    const html = Buffer.from("<html><script>alert(1)</script></html>").toString("base64");
    const cases: unknown[] = [{ "products/evil.webp": html }, { "products/n.webp": 12345 }, { "products/o.webp": { length: 4096 } }, ["products/a.webp"]];
    for (const media of cases) {
      for (const url of ["/api/backup/preview", "/api/backup/restore"]) {
        const r = await seller.req("POST", url, restoreForm({ ...json, media }));
        expect(r.status, `${url} ${JSON.stringify(media).slice(0, 40)}`).toBe(400);
      }
    }
    expect(mediaFiles()).toEqual(before);
    expect((await fetch(`${srv.base}/media/products/evil.webp`)).status).toBe(404);
  });

  it("still restores a genuine image", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#3366ff" } }).png().toBuffer();
    const r = await seller.req("POST", "/api/backup/restore", restoreForm({ ...json, media: { "products/restored.png": png.toString("base64") } }));
    expect(r.status).toBe(200);
    const img = await fetch(`${srv.base}/media/products/restored.png`);
    expect(img.status).toBe(200);
    expect(Buffer.from(await img.arrayBuffer()).equals(png)).toBe(true);
  });

  it("falls back to defaults instead of serving a logo path outside the media folder", async () => {
    const tables = structuredClone(json.tables);
    const booth = tables.settings.find((r: any) => r.key === "booth") ?? tables.settings[tables.settings.push({ key: "booth", value: "{}", updated_at: new Date().toISOString() }) - 1];
    booth.value = JSON.stringify({ boothName: "X", eventName: "", logoPath: "//evil.example/x.png", timeZone: "Asia/Seoul" });
    const r = await seller.req("POST", "/api/backup/restore", restoreForm({ ...json, tables }));
    expect(r.status).toBe(200);
    expect((await seller.ok(seller.get("/api/settings"))).booth.logoPath).toBeNull();
    await seller.ok(seller.req("POST", "/api/backup/restore", restoreForm(json)));
  });
});

describe("the Host header is never echoed unchecked", () => {
  it("accepts host names and addresses, with or without a port", () => {
    for (const ok of ["localhost", "localhost:4848", "192.168.0.10:4848", "pos.example.com", "DESKTOP-AB_1:4848", "[::1]:4848", "[fe80::1]"]) {
      expect(safeHost(ok), ok).toBe(ok);
    }
    for (const bad of ["", "evil.example; script-src *", "a b", "evil.example/x", "evil.example\r\nx: y", "a@b", "host:port", "x".repeat(300), "'self'"]) {
      expect(safeHost(bad), bad).toBeNull();
    }
    expect(safeHost(undefined)).toBeNull();
  });

  it("rejects a crafted Host instead of writing it into the policy, redirect or pairing link", async () => {
    const evil = "evil.example; script-src *";
    const r = await rawGet(srv.port, "/api/health", { host: evil });
    expect(r.status).toBe(400);
    expect(r.headers["content-security-policy"]).not.toContain("evil.example");
    expect(r.headers["content-security-policy"]).toContain("connect-src 'self' ws://localhost wss://localhost;");

    const redirect = await rawGet(srv.port, "/api/health", { host: evil, "x-forwarded-proto": "http", "cf-ray": "t" });
    expect(redirect.status).toBe(400);
    expect(redirect.headers.location).toBeUndefined();

    const ok = await rawGet(srv.port, "/api/health", { host: `127.0.0.1:${srv.port}` });
    expect(ok.status).toBe(200);
    expect(ok.headers["content-security-policy"]).toContain(`ws://127.0.0.1:${srv.port} wss://127.0.0.1:${srv.port};`);
  });
});

describe("removed payment QR", () => {
  it("is deleted from disk when it is removed or replaced", async () => {
    const upload = async (link: string) => {
      const fd = new FormData();
      fd.append("file", new Blob([new Uint8Array(await QRCode.toBuffer(link, { margin: 4, scale: 8 }))], { type: "image/png" }), "qr.png");
      const r = await seller.ok(seller.req("POST", "/api/settings/payment-qr", fd));
      return r.settings.account.kakaoPayQrPath as string;
    };
    // Dummy payloads only: not real KakaoPay codes.
    const first = await upload("https://qr.kakaopay.com/TESTONLY0000000000000001");
    expect((await fetch(`${srv.base}/media/${first}`)).status).toBe(200);
    const second = await upload("https://qr.kakaopay.com/TESTONLY0000000000000002");
    expect(second).not.toBe(first);
    expect((await fetch(`${srv.base}/media/${first}`)).status).toBe(404);
    expect((await fetch(`${srv.base}/media/${second}`)).status).toBe(200);

    await seller.ok(seller.del("/api/settings/payment-qr/kakaopay"));
    expect((await fetch(`${srv.base}/media/${second}`)).status).toBe(404);
    expect(fs.readdirSync(path.join(srv.ctx.config.mediaDir, "branding")).filter((f) => f.startsWith("kakaopay-"))).toEqual([]);
  });
});

describe("what a stranger can learn or break", () => {
  it("does not reveal the auto-lock time before login", async () => {
    await seller.ok(seller.patch("/api/settings/security", { autoLockMinutes: 30 }));
    expect((await srv.client().get("/api/auth/status")).body.autoLockMinutes).toBe(0);
    expect((await seller.get("/api/auth/status")).body.autoLockMinutes).toBe(30);
    await seller.ok(seller.patch("/api/settings/security", { autoLockMinutes: 0 }));
  });

  it("answers malformed requests with 4xx, never a server error", async () => {
    const raw = (method: string, url: string, body: string) =>
      fetch(srv.base + url, { method, body, headers: { cookie: seller.cookieHeader(), "x-csrf-token": seller.csrf!, "content-type": "application/json" } });
    const writes = [
      "/api/cart/items",
      "/api/cart/custom",
      "/api/cart/checkout",
      "/api/orders/1/revise",
      "/api/orders/1/payment-method",
      "/api/orders/1/memo",
      "/api/orders/1/refund",
      "/api/orders/1/cancel",
      "/api/orders/1/payments",
    ];
    for (const url of writes) {
      for (const body of ["null", "[]", '"x"', "0", "{}"]) {
        const r = await raw("POST", url, body);
        expect(r.status, `${url} ${body}`).toBeGreaterThanOrEqual(400);
        expect(r.status, `${url} ${body}`).toBeLessThan(500);
      }
    }
    expect((await raw("PATCH", "/api/cart", "null")).status).toBe(400);
    expect((await raw("PATCH", "/api/cart/items/1", "null")).status).toBe(400);
    for (const q of ["from=xx&to=yy", "from=9999-99-99&to=0000-00-00", "from=9999-12-31&to=9999-12-31", "from=0000-01-01"]) {
      expect((await seller.get(`/api/orders?${q}`)).status, q).toBe(400);
    }
    expect((await seller.get("/api/orders?from=2026-11-01&to=2026-12-31")).status).toBe(200);
    expect((await seller.get("/api/cart")).status).toBe(200);
  });

  it("limits how long a request may take to arrive", () => {
    expect(srv.app.server.requestTimeout).toBe(300_000);
  });
});
