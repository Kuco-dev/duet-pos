import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { randomUUID } from "node:crypto";
import { type Client, configureAccount, loggedInSeller, productByCode, startServer } from "../helpers/server.ts";

type Server = Awaited<ReturnType<typeof startServer>>;
let srv: Server;
let seller: Client;
let display: Client;
let catalog: any;

class Socket {
  ws: WebSocket;
  messages: any[] = [];
  private waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];

  constructor(url: string, cookie: string) {
    this.ws = new WebSocket(url, { headers: { cookie } });
    this.ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      this.messages.push(m);
      this.waiters = this.waiters.filter((w) => {
        if (!w.pred(m)) return true;
        w.resolve(m);
        return false;
      });
    });
  }

  open() {
    return new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", reject);
    });
  }

  next(pred: (m: any) => boolean, timeout = 3_000): Promise<any> {
    const existing = this.messages.find(pred);
    if (existing) {
      this.messages = this.messages.filter((m) => m !== existing);
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout waiting for message")), timeout);
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(t);
          this.messages = this.messages.filter((x) => x !== m);
          resolve(m);
        },
      });
    });
  }

  close() {
    this.ws.close();
  }
}

const wsUrl = (path: string) => srv.base.replace("http", "ws") + path;

beforeAll(async () => {
  srv = await startServer();
  seller = await loggedInSeller(srv.base);
  await configureAccount(seller);
  await seller.ok(seller.patch("/api/settings/display", { autoResetSeconds: 1, transitionMode: "either" }));
  catalog = await seller.ok(seller.get("/api/catalog"));
  const pairing = await seller.ok(seller.post("/api/displays/pairing"));
  display = srv.client();
  await display.ok(display.post("/api/display/pair", { code: pairing.code }));
});

afterAll(async () => {
  await srv.close();
});

describe("websocket sync", () => {
  it("rejects unauthenticated sockets", async () => {
    const s = new Socket(wsUrl("/ws/display"), "");
    const code = await new Promise<number>((resolve) => s.ws.on("close", (c) => resolve(c)));
    expect(code).toBe(4001);
  });

  it("closes sockets with an unparseable or foreign Origin instead of crashing", async () => {
    for (const origin of ["null", "http://evil.example"]) {
      const ws = new WebSocket(wsUrl("/ws/display"), { headers: { cookie: display.cookieHeader(), origin } });
      const code = await new Promise<number>((resolve) => ws.on("close", (c) => resolve(c)));
      expect(code).toBe(4001);
    }
  });

  it("pushes cart, QR and thank-you state to the display in order", async () => {
    const d = new Socket(wsUrl("/ws/display"), display.cookieHeader());
    await d.open();
    const first = await d.next((m) => m.type === "display.state");
    expect(first.state.mode).toBe("idle");

    const t0 = performance.now();
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id, quantity: 2 }));
    const s1 = await d.next((m) => m.type === "display.state" && m.state.mode === "cart");
    const latency = performance.now() - t0;
    expect(s1.state.cart.total).toBe(2_000);
    expect(latency).toBeLessThan(200);
    expect(s1.state.seq).toBeGreaterThan(first.state.seq);

    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "11").id }));
    await seller.ok(seller.patch("/api/cart", { paymentMethod: "transfer" }));
    const s2 = await d.next((m) => m.type === "display.state" && m.state.cart?.transfer);
    expect(s2.state.cart.total).toBe(32_000);
    expect(new URL(s2.state.cart.transfer.deepLink).searchParams.get("amount")).toBe("32000");

    await seller.ok(seller.patch("/api/cart", { orderDiscount: { type: "amount", value: 2_000 } }));
    const s3 = await d.next((m) => m.type === "display.state" && m.state.cart?.total === 30_000);
    expect(new URL(s3.state.cart.transfer.deepLink).searchParams.get("amount")).toBe("30000");

    const cart = await seller.ok(seller.get("/api/cart"));
    await seller.ok(
      seller.post("/api/cart/checkout", {
        cartId: cart.id,
        cartVersion: cart.version,
        idempotencyKey: randomUUID().replaceAll("-", ""),
        paymentMethod: "transfer",
      }),
    );
    const thanks = await d.next((m) => m.type === "display.state" && m.state.mode === "thanks");
    expect(thanks.state.thanks.total).toBe(30_000);
    expect(thanks.state.cart).toBeNull();
    const reset = await d.next((m) => m.type === "display.state" && m.state.cause === "display.reset", 3_000);
    expect(reset.state.mode).toBe("idle");
    d.close();
  });

  it("starting a new order replaces the thank-you screen immediately and the old timer does not reset it", async () => {
    await seller.ok(seller.patch("/api/settings/display", { autoResetSeconds: 2 }));
    const d = new Socket(wsUrl("/ws/display"), display.cookieHeader());
    await d.open();
    await d.next((m) => m.type === "display.state");
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id }));
    const cart = await seller.ok(seller.get("/api/cart"));
    await seller.ok(
      seller.post("/api/cart/checkout", { cartId: cart.id, cartVersion: cart.version, idempotencyKey: randomUUID().replaceAll("-", ""), paymentMethod: "cash" }),
    );
    await d.next((m) => m.state?.mode === "thanks");
    d.messages = [];
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "19").id }));
    const next = await d.next((m) => m.state?.mode === "cart");
    expect(next.state.cart.total).toBe(2_000);
    await new Promise((r) => setTimeout(r, 2_500));
    expect(d.messages.filter((m) => m.state?.cause === "display.reset")).toHaveLength(0);
    const current = await display.ok(display.get("/api/display/state"));
    expect(current.mode).toBe("cart");
    await seller.ok(seller.post("/api/cart/clear"));
    d.close();
  });

  it("a reconnecting display receives the latest cart and QR (scenario E)", async () => {
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "05").id }));
    await seller.ok(seller.patch("/api/cart", { paymentMethod: "transfer" }));
    await seller.ok(seller.post("/api/cart/items", { productId: productByCode(catalog, "03").id }));
    const d = new Socket(wsUrl("/ws/display"), display.cookieHeader());
    await d.open();
    const snap = await d.next((m) => m.type === "display.state");
    expect(snap.state.mode).toBe("cart");
    expect(snap.state.cart.total).toBe(51_000);
    expect(new URL(snap.state.cart.transfer.deepLink).searchParams.get("amount")).toBe("51000");
    await seller.ok(seller.post("/api/cart/clear"));
    d.close();
  });

  it("only one seller device controls the cart; takeover requires an explicit claim", async () => {
    const phone = await loggedInSeller(srv.base, false);
    const sock = new Socket(wsUrl("/ws/seller"), seller.cookieHeader());
    await sock.open();
    await seller.ok(seller.post("/api/control/claim"));
    const denied = await phone.post("/api/cart/items", { productId: productByCode(catalog, "03").id });
    expect(denied.status).toBe(409);
    expect(denied.body.error.code).toBe("NOT_CONTROLLER");
    await phone.ok(phone.post("/api/control/claim"));
    const ok = await phone.post("/api/cart/items", { productId: productByCode(catalog, "03").id });
    expect(ok.status).toBe(200);
    expect((await seller.post("/api/cart/clear")).status).toBe(409);
    await phone.ok(phone.post("/api/cart/clear"));
    await seller.ok(seller.post("/api/control/claim"));
    sock.close();
  });
});
