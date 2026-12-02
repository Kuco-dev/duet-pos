import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, TEST_PIN, loggedInSeller, startServer } from "../helpers/server.ts";
import { hashPin } from "../../server/services/auth.ts";
import { describeClient } from "../../server/services/network.ts";

type Server = Awaited<ReturnType<typeof startServer>>;

/** Headers a tunnel on this machine (e.g. cloudflared) adds for a visitor at `ip`. */
const tunnel = (ip: string, proto = "https") => ({ "cf-connecting-ip": ip, "x-forwarded-for": ip, "x-forwarded-proto": proto, "cf-ray": "test" });

describe("requests relayed by a tunnel on this machine", () => {
  let srv: Server;
  const visitor = "203.0.113.9";

  beforeAll(async () => {
    srv = await startServer();
  });
  afterAll(async () => {
    await srv.close();
  });

  it("cannot claim an unconfigured POS or use laptop-only actions", async () => {
    const remote = srv.client();
    const status = await remote.req("GET", "/api/auth/status", undefined, tunnel(visitor));
    expect(status.body.pinConfigured).toBe(false);
    expect(status.body.canSetup).toBe(false);

    const setup = await remote.req("POST", "/api/auth/setup", { pin: TEST_PIN }, tunnel(visitor));
    expect(setup.status).toBe(403);
    expect(setup.body.error.code).toBe("LOCAL_ONLY");

    // A wrong token keeps the test process alive either way; the error code shows which check refused.
    const stop = await remote.req("POST", "/api/system/shutdown", {}, { ...tunnel(visitor), "x-runtime-token": "wrong" });
    expect(stop.body.error.code).toBe("LOCAL_ONLY");
    const localStop = await srv.client().req("POST", "/api/system/shutdown", {}, { "x-runtime-token": "wrong" });
    expect(localStop.body.error.code).toBe("FORBIDDEN");

    expect((await srv.client().get("/api/auth/status")).body.canSetup).toBe(true);
  });

  it("gets Secure cookies, HSTS and a wss:// policy over HTTPS while plain LAN access is unchanged", async () => {
    await loggedInSeller(srv.base);

    const login = await srv.client().req("POST", "/api/auth/login", { pin: TEST_PIN }, tunnel(visitor));
    expect(login.status).toBe(200);
    const cookie = login.headers.getSetCookie().find((c) => c.startsWith("pos_seller="))!;
    expect(cookie).toMatch(/;\s*Secure/i);
    expect(cookie).toMatch(/;\s*HttpOnly/i);
    expect(cookie).toMatch(/;\s*SameSite=Strict/i);
    expect(login.headers.get("strict-transport-security")).toContain("max-age=");
    expect(login.headers.get("content-security-policy")).toContain(`wss://127.0.0.1:${srv.port}`);

    const direct = await srv.client().req("POST", "/api/auth/login", { pin: TEST_PIN });
    expect(direct.status).toBe(200);
    expect(direct.headers.getSetCookie().find((c) => c.startsWith("pos_seller="))).not.toMatch(/;\s*Secure/i);
    expect(direct.headers.get("strict-transport-security")).toBeNull();
    expect(direct.headers.get("content-security-policy")).toContain(`ws://127.0.0.1:${srv.port}`);

    const log = srv.ctx.db.get<{ after_json: string }>("SELECT after_json FROM audit_logs WHERE action = 'auth.login' ORDER BY id LIMIT 1 OFFSET 0");
    expect(JSON.parse(log!.after_json)).toEqual({ ip: visitor, via: "remote" });
  });

  it("sends plain-HTTP visitors to HTTPS", async () => {
    const res = await fetch(`${srv.base}/api/health?x=1`, { headers: tunnel(visitor, "http"), redirect: "manual" });
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`https://127.0.0.1:${srv.port}/api/health?x=1`);

    const post = await srv.client().req("POST", "/api/auth/login", { pin: TEST_PIN }, tunnel(visitor, "http"));
    expect(post.status).toBe(400);
    expect(post.body.error.code).toBe("HTTPS_REQUIRED");
  });

  it("issues single-use pairing links that point at the address the seller is using", async () => {
    const seller = srv.client();
    const login = await seller.req("POST", "/api/auth/login", { pin: TEST_PIN }, tunnel(visitor));
    seller.csrf = login.body.csrfToken;

    const pairing = (await seller.req("POST", "/api/displays/pairing", {}, tunnel(visitor))).body;
    expect(pairing.url.startsWith(`https://127.0.0.1:${srv.port}/display?pair=`)).toBe(true);
    expect(pairing.token).toBeUndefined();
    const token = new URL(pairing.url).searchParams.get("pair")!;
    expect(token.length).toBeGreaterThan(20);

    expect((await srv.client().post("/api/display/pair", { code: token })).status).toBe(200);
    expect((await srv.client().post("/api/display/pair", { code: token })).status).toBe(401);
    expect((await srv.client().post("/api/display/pair", { code: pairing.code })).status).toBe(401);

    const typed = (await seller.req("POST", "/api/displays/pairing", {}, tunnel(visitor))).body;
    expect((await srv.client().post("/api/display/pair", { code: typed.code })).status).toBe(200);
    expect((await srv.client().post("/api/display/pair", { code: typed.code })).status).toBe(401);

    const local = await loggedInSeller(srv.base, false);
    const lan = await local.ok(local.post("/api/displays/pairing"));
    expect(lan.url.startsWith("http://")).toBe(true);
  });

  it("reveals nothing about the environment on the health check", async () => {
    expect((await srv.client().get("/api/health")).body).toEqual({ ok: true });
  });

  it("treats a loopback request for a public host name as remote even without forwarding headers", async () => {
    const body = await new Promise<string>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: srv.port, path: "/api/auth/status", headers: { host: "pos.example.com" } }, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve(data));
      });
      req.on("error", reject);
      req.end();
    });
    expect(JSON.parse(body).canSetup).toBe(false);
  });
});

describe("PIN attempt limits", () => {
  let srv: Server;
  let owner: Client;

  beforeAll(async () => {
    srv = await startServer();
    owner = await loggedInSeller(srv.base);
  });
  afterAll(async () => {
    await srv.close();
  });

  it("verifies parallel attempts one at a time", async () => {
    const ip = "198.51.100.7";
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => srv.client().req("POST", "/api/auth/login", { pin: String(100000 + i) }, tunnel(ip))),
    );
    const count = (status: number) => results.filter((r) => r.status === status).length;
    expect(count(401)).toBe(5);
    expect(count(429)).toBe(35);
    expect((await srv.client().req("POST", "/api/auth/login", { pin: TEST_PIN }, tunnel(ip))).status).toBe(429);

    const logged = srv.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'auth.login_failed' AND after_json LIKE ?", `%"ip":"${ip}"%`);
    expect(logged?.n).toBe(5);
  }, 30_000);

  it("keeps failures from the internet from locking out the booth", async () => {
    // Five more failures from different addresses reach the shared internet ceiling (10 per 10 minutes).
    for (let i = 0; i < 5; i++) {
      expect((await srv.client().req("POST", "/api/auth/login", { pin: "000000" }, tunnel(`198.51.100.${20 + i}`))).status).toBe(401);
    }
    const stranger = "198.51.100.99";
    expect((await srv.client().req("POST", "/api/auth/login", { pin: TEST_PIN }, tunnel(stranger))).status).toBe(429);
    expect((await srv.client().req("GET", "/api/auth/status", undefined, tunnel(stranger))).body.retryAfter).toBeGreaterThan(0);

    expect((await srv.client().get("/api/auth/status")).body.retryAfter).toBe(0);
    expect((await srv.client().post("/api/auth/login", { pin: TEST_PIN })).status).toBe(200);

    // A device that is already logged in can still unlock, even from the internet.
    await owner.ok(owner.post("/api/auth/lock"));
    expect((await owner.req("POST", "/api/auth/unlock", { pin: TEST_PIN }, tunnel(stranger))).status).toBe(200);
  }, 30_000);

  it("limits a logged-in device by its own session", async () => {
    const other = await loggedInSeller(srv.base, false);
    await other.ok(other.post("/api/auth/lock"));
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await other.post("/api/auth/unlock", { pin: "111111" })).status);
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);

    await owner.ok(owner.post("/api/auth/lock"));
    expect((await owner.post("/api/auth/unlock", { pin: TEST_PIN })).status).toBe(200);
  }, 30_000);
});

describe("PIN length", () => {
  let srv: Server;

  beforeAll(async () => {
    srv = await startServer();
  });
  afterAll(async () => {
    await srv.close();
  });

  it("requires at least 6 digits for a new PIN", async () => {
    expect((await srv.client().post("/api/auth/setup", { pin: "1234" })).status).toBe(400);
    expect((await srv.client().post("/api/auth/setup", { pin: "12345" })).status).toBe(400);
    const seller = await loggedInSeller(srv.base);
    expect((await seller.post("/api/auth/change-pin", { currentPin: TEST_PIN, newPin: "1234" })).status).toBe(400);
    expect((await srv.client().post("/api/auth/login", { pin: TEST_PIN })).status).toBe(200);
  });

  it("still accepts a shorter PIN that was set by an earlier version", async () => {
    srv.ctx.db.run("UPDATE auth_secrets SET value = ? WHERE key = 'pin_hash'", await hashPin("4821"));
    expect((await srv.client().post("/api/auth/login", { pin: "4821" })).status).toBe(200);

    // ...but never over the internet, where a 4-digit PIN could be guessed within the attempt limit.
    const remote = await srv.client().req("POST", "/api/auth/login", { pin: "4821" }, tunnel("203.0.113.40"));
    expect(remote.status).toBe(400);
    expect(remote.body.error.code).toBe("PIN_TOO_SHORT");
  });
});

describe("describeClient", () => {
  it("classifies direct connections by where they come from", () => {
    expect(describeClient("::ffff:127.0.0.1", {}, true)).toMatchObject({ scope: "local", ip: "127.0.0.1", key: "local:127.0.0.1", https: false });
    expect(describeClient("192.168.0.50", {}, false)).toMatchObject({ scope: "lan", ip: "192.168.0.50" });
  });

  it("does not believe relay headers sent from another machine", () => {
    const spoofed = describeClient("192.168.0.50", { "cf-connecting-ip": "127.0.0.1", "x-forwarded-proto": "https" }, false);
    expect(spoofed).toMatchObject({ scope: "remote", ip: "192.168.0.50", https: false, needsHttps: false });
  });

  it("uses the last X-Forwarded-For entry, which is the one the local proxy wrote", () => {
    expect(describeClient("127.0.0.1", { "x-forwarded-for": "10.0.0.1, 203.0.113.5" }, true).ip).toBe("203.0.113.5");
  });

  it("reads the scheme from CF-Visitor when X-Forwarded-Proto is missing", () => {
    expect(describeClient("127.0.0.1", { "cf-visitor": '{"scheme":"https"}' }, true)).toMatchObject({ scope: "remote", https: true });
    expect(describeClient("127.0.0.1", { "cf-ray": "x" }, true)).toMatchObject({ scope: "remote", https: false, needsHttps: false });
  });

  it("groups IPv6 visitors by /64", () => {
    const a = describeClient("127.0.0.1", { "cf-connecting-ip": "2001:db8:1:2:aaaa::1" }, true);
    const b = describeClient("127.0.0.1", { "cf-connecting-ip": "2001:0db8:0001:0002:bbbb::2" }, true);
    const c = describeClient("127.0.0.1", { "cf-connecting-ip": "2001:db8:1:3::1" }, true);
    expect(a.key).toBe("remote:2001:db8:1:2::/64");
    expect(b.key).toBe(a.key);
    expect(c.key).not.toBe(a.key);
  });
});
