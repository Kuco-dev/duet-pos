import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../server/app.ts";
import { createConfig } from "../../server/config.ts";

export const TEST_PIN = "482915";
// Non-transferable dummy account used only by automated tests.
export const TEST_ACCOUNT = "0000123456789";

export class Client {
  base: string;
  cookies = new Map<string, string>();
  csrf: string | null = null;

  constructor(base: string) {
    this.base = base;
  }

  cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async req<T = any>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T; headers: Headers }> {
    const h: Record<string, string> = { ...headers };
    if (this.cookies.size) h.cookie = this.cookieHeader();
    if (this.csrf && method !== "GET") h["x-csrf-token"] = this.csrf;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      h["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.base + url, { method, headers: h, body: payload });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const [k, ...v] = pair.split("=");
      const value = v.join("=");
      if (!value || /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)) this.cookies.delete(k);
      else this.cookies.set(k, value);
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // non-JSON
    }
    return { status: res.status, body: parsed as T, headers: res.headers };
  }

  get<T = any>(url: string) {
    return this.req<T>("GET", url);
  }
  post<T = any>(url: string, body?: unknown) {
    return this.req<T>("POST", url, body ?? {});
  }
  patch<T = any>(url: string, body?: unknown) {
    return this.req<T>("PATCH", url, body ?? {});
  }
  del<T = any>(url: string) {
    return this.req<T>("DELETE", url);
  }

  async ok<T = any>(p: Promise<{ status: number; body: T }>): Promise<T> {
    const r = await p;
    if (r.status >= 400) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
    return r.body;
  }
}

export async function startServer(dataDir?: string) {
  const dir = dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "pos-test-"));
  const config = createConfig({ env: "test", dataDir: dir, port: 0, host: "127.0.0.1" });
  const { app, ctx } = await createApp(config, { runtimeToken: "test-runtime" });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  ctx.network.port = port;
  const base = `http://127.0.0.1:${port}`;
  return {
    app,
    ctx,
    base,
    dir,
    port,
    client: () => new Client(base),
    async close(removeDir = true) {
      await app.close();
      if (removeDir) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function loggedInSeller(base: string, setup = true): Promise<Client> {
  const c = new Client(base);
  const r = await c.post(setup ? "/api/auth/setup" : "/api/auth/login", { pin: TEST_PIN });
  if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
  c.csrf = r.body.csrfToken;
  return c;
}

export async function configureAccount(c: Client) {
  return c.ok(
    c.patch("/api/settings/account", { bankLabel: "카카오뱅크", tossBank: "카카오", accountNo: TEST_ACCOUNT, holder: "테스트" }),
  );
}

export function productByCode(catalog: any, code: string) {
  const p = catalog.products.find((x: any) => x.code === code);
  if (!p) throw new Error(`no product ${code}`);
  return p;
}
