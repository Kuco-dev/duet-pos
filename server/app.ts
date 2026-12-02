import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { ZodError } from "zod";
import type { AppConfig } from "./config.ts";
import { Db } from "./db/database.ts";
import { migrate } from "./db/migrations.ts";
import { seedCatalog } from "./db/seed.ts";
import { HttpError } from "./util.ts";
import type { CartSnapshot, SettingsGroup } from "../shared/types.ts";
import { AuthService, DISPLAY_COOKIE, SELLER_COOKIE, type DisplaySession, type SellerSession } from "./services/auth.ts";
import { SettingsService } from "./services/settings.ts";
import { CatalogService } from "./services/catalog.ts";
import { CartService } from "./services/cart.ts";
import { OrderService } from "./services/orders.ts";
import { StatsService } from "./services/stats.ts";
import { ExportService } from "./services/exports.ts";
import { BackupService } from "./services/backup.ts";
import { DisplayService } from "./services/display.ts";
import { RealtimeHub } from "./services/realtime.ts";
import { ControlService } from "./services/control.ts";
import { MAX_UPLOAD_BYTES, resolveMediaPath } from "./services/media.ts";
import { type ClientInfo, describeClient, isLoopback, listLanAddresses, safeHost } from "./services/network.ts";
import { writeAudit } from "./services/audit.ts";
import { registerAuthRoutes } from "./routes/auth.ts";
import { registerCatalogRoutes } from "./routes/catalog.ts";
import { registerSalesRoutes } from "./routes/sales.ts";
import { registerAdminRoutes } from "./routes/admin.ts";
import { registerRealtimeRoutes } from "./routes/realtime.ts";

declare module "fastify" {
  interface FastifyRequest {
    seller: SellerSession | null;
    display: DisplaySession | null;
    clientInfo: ClientInfo;
  }
}

export interface AppContext {
  config: AppConfig;
  db: Db;
  settings: SettingsService;
  auth: AuthService;
  catalog: CatalogService;
  cart: CartService;
  orders: OrderService;
  stats: StatsService;
  exports: ExportService;
  backup: BackupService;
  display: DisplayService;
  hub: RealtimeHub;
  control: ControlService;
  network: { selected: string | null; port: number; boundHost: string };
  runtimeToken: string;
  emitCart: (cart: CartSnapshot, cause: string) => void;
  emitSettings: (groups: SettingsGroup[]) => void;
  requireSeller: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requireController: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requireLocal: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  shutdown: () => Promise<void>;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export async function createApp(config: AppConfig, opts: { logger?: boolean; runtimeToken?: string } = {}) {
  const db = new Db(config.dbPath);
  migrate(db);
  seedCatalog(db);

  const settings = new SettingsService(db);
  const auth = new AuthService(db, () => settings.get("security").autoLockMinutes);
  const hub = new RealtimeHub(auth);
  const control = new ControlService(hub, auth);
  const catalog = new CatalogService(db, () => {
    hub.toSellers({ type: "catalog.updated" });
    ctx.emitCart(cart.snapshot(), "catalog.updated");
  });
  const cart = new CartService(db, catalog, settings);
  const orders = new OrderService(db, catalog, cart, settings);
  const stats = new StatsService(db, settings);
  const exportsSvc = new ExportService(db, stats, settings);
  const backup = new BackupService(db, config.backupDir, config.mediaDir);
  // Snapshots written before 1.2.1 included the PIN hash and sessions; they are cleaned once, on the first start after the update.
  const scrubbed = backup.scrubExisting();
  if (scrubbed > 0) writeAudit(db, { action: "backup.scrub", entity: "system", after: { files: scrubbed }, reason: "이전 백업 파일에서 PIN 해시와 로그인 세션 제거" });
  const display = new DisplayService(settings, (state) => hub.toDisplays({ type: "display.state", state }));

  const app: FastifyInstance = Fastify({
    logger: opts.logger ? { level: "info" } : false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: false,
    // Fastify turns Node's request timeout off by default; without it a client can hold a connection open with a body that never ends.
    requestTimeout: 300_000,
  });

  // Checked on every request, so the interface list is cached briefly.
  let lanCache = { at: 0, addresses: new Set<string>() };
  const localAddresses = () => {
    if (Date.now() - lanCache.at > 5_000) lanCache = { at: Date.now(), addresses: new Set(listLanAddresses().map((a) => a.address)) };
    return lanCache.addresses;
  };
  const isLocalMachine = (ip: string | undefined) => isLoopback(ip) || (!!ip && localAddresses().has(ip.replace(/^::ffff:/, "")));

  const ctx: AppContext = {
    config,
    db,
    settings,
    auth,
    catalog,
    cart,
    orders,
    stats,
    exports: exportsSvc,
    backup,
    display,
    hub,
    control,
    network: { selected: null, port: config.port, boundHost: config.host },
    runtimeToken: opts.runtimeToken ?? "",
    emitCart: (snapshot, cause) => {
      hub.toSellers({ type: "cart.updated", cart: snapshot, cause });
      display.cartChanged(snapshot, cause);
    },
    emitSettings: (groups) => {
      hub.toSellers({ type: "settings.updated", groups });
      if (groups.some((g) => g === "booth" || g === "display" || g === "account")) {
        if (groups.includes("account")) ctx.emitCart(cart.snapshot(), "transfer-instructions.updated");
        else display.settingsChanged();
      }
    },
    requireSeller: async (req) => {
      const s = req.seller;
      if (!s) throw new HttpError(401, "UNAUTHENTICATED", "로그인이 필요합니다.");
      if (s.lockedAt) throw new HttpError(423, "LOCKED", "화면이 잠겨 있습니다. PIN을 입력해 잠금을 해제하세요.");
      if (!SAFE_METHODS.has(req.method)) {
        const token = req.headers["x-csrf-token"];
        if (token !== s.csrfToken) throw new HttpError(403, "CSRF", "요청을 확인할 수 없습니다. 화면을 새로고침하세요.");
      }
      auth.touch(s);
      control.noteActivity(s.id);
    },
    requireController: async (req) => {
      control.ensure(req.seller!);
    },
    requireLocal: async (req) => {
      if (req.clientInfo.scope !== "local") {
        throw new HttpError(403, "LOCAL_ONLY", "이 작업은 POS 서버가 실행 중인 노트북에서만 할 수 있습니다.");
      }
    },
    shutdown: async () => {
      await app.close();
    },
  };

  control.onChange = () => hub.toSellers({ type: "control.changed", control: control.publicStatus() });
  hub.onDisplayChange = () => hub.toSellers({ type: "connection.status", displays: hub.displayClients(), sellers: hub.sellerCount() });
  display.cartChanged(cart.snapshot(), "startup");

  await app.register(fastifyCookie);
  await app.register(fastifyMultipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } });
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  app.decorateRequest("seller", null);
  app.decorateRequest("display", null);
  app.decorateRequest("clientInfo", null as unknown as ClientInfo);

  app.addHook("onRequest", async (req, reply) => {
    // The Host header is echoed into the CSP, the HTTPS redirect and pairing links, so a malformed one is refused outright.
    if (req.headers.host !== undefined && !safeHost(req.headers.host)) throw new HttpError(400, "BAD_HOST", "요청 주소가 올바르지 않습니다.");
    const peer = req.socket.remoteAddress;
    const thisMachine = isLocalMachine(peer);
    // A tunnel that adds no forwarding headers still passes the public host name through.
    const hostName = (req.headers.host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
    const hostIsThisMachine = hostName === "localhost" || hostName === os.hostname().toLowerCase() || isLocalMachine(hostName);
    req.clientInfo = describeClient(peer, req.headers, thisMachine, hostIsThisMachine);
    // A tunnel started on this laptop still connects from loopback, so it keeps working with LAN access off.
    if (!settings.get("security").lanEnabled && !thisMachine) {
      reply.code(403).header("content-type", "text/plain; charset=utf-8").send("LAN 접속이 꺼져 있습니다. 판매자 설정에서 LAN 접속을 켜세요.");
      return reply;
    }
    if (req.clientInfo.needsHttps) {
      if (SAFE_METHODS.has(req.method) && req.headers.host) return reply.redirect(`https://${req.headers.host}${req.url}`, 308);
      throw new HttpError(400, "HTTPS_REQUIRED", "HTTPS 주소로 접속하세요.");
    }
    const origin = req.headers.origin;
    if (origin && !SAFE_METHODS.has(req.method)) {
      let ok = false;
      try {
        ok = new URL(origin).host === req.headers.host;
      } catch {
        ok = false;
      }
      if (!ok) throw new HttpError(403, "BAD_ORIGIN", "허용되지 않은 출처의 요청입니다.");
    }
    req.seller = auth.sellerSession(req.cookies[SELLER_COOKIE]);
    req.display = auth.displaySession(req.cookies[DISPLAY_COOKIE]);
  });

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Frame-Options", "SAMEORIGIN");
    // clientInfo is unset when Fastify rejects a request before the onRequest hook runs.
    if (req.clientInfo?.https) reply.header("Strict-Transport-Security", "max-age=15552000");
    const host = safeHost(req.headers.host) ?? "localhost";
    // Both schemes are listed so the live connection does not depend on the relay reporting the visitor's protocol.
    reply.header(
      "Content-Security-Policy",
      `default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' ws://${host} wss://${host}; frame-ancestors 'self'; object-src 'none'; base-uri 'self'`,
    );
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      reply.code(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    if (err instanceof ZodError) {
      reply.code(400).send({ error: { code: "VALIDATION", message: err.issues[0]?.message ?? "입력값이 올바르지 않습니다.", details: err.issues } });
      return;
    }
    const e = err as { statusCode?: number; code?: string; message: string };
    if (e.code === "FST_REQ_FILE_TOO_LARGE" || e.code === "FST_FILES_LIMIT") {
      reply.code(413).send({ error: { code: "FILE_TOO_LARGE", message: "파일 용량이 너무 큽니다. (최대 8MB)" } });
      return;
    }
    if (e.statusCode && e.statusCode < 500) {
      reply.code(e.statusCode).send({ error: { code: e.code ?? "BAD_REQUEST", message: e.message } });
      return;
    }
    req.log.error(err);
    reply.code(500).send({ error: { code: "INTERNAL", message: "서버 오류가 발생했습니다. 잠시 후 다시 시도하세요." } });
  });

  app.get("/api/health", async () => ({ ok: true }));

  // Product images and the booth logo are shown on the public customer display, so they are not auth-gated.
  app.get<{ Params: { kind: string; file: string } }>("/media/:kind/:file", async (req, reply) => {
    const full = resolveMediaPath(config.mediaDir, `${req.params.kind}/${req.params.file}`);
    if (!full || !fs.existsSync(full)) throw new HttpError(404, "NOT_FOUND", "이미지를 찾을 수 없습니다.");
    const ext = path.extname(full).slice(1);
    reply.header("Content-Type", ext === "webp" ? "image/webp" : ext === "png" ? "image/png" : "image/jpeg");
    reply.header("Cache-Control", "public, max-age=31536000, immutable");
    return reply.send(fs.createReadStream(full));
  });

  await registerAuthRoutes(app, ctx);
  await registerCatalogRoutes(app, ctx);
  await registerSalesRoutes(app, ctx);
  await registerAdminRoutes(app, ctx);
  await registerRealtimeRoutes(app, ctx);

  if (fs.existsSync(path.join(config.distDir, "index.html"))) {
    // Serve /assets per request (wildcard): a startup snapshot of dist/ would 404 on hashed files after a rebuild.
    await app.register(fastifyStatic, { root: path.join(config.distDir, "assets"), prefix: "/assets/", wildcard: true, index: false, immutable: true, maxAge: "365d" });
    await app.register(fastifyStatic, { root: config.distDir, prefix: "/", wildcard: false, index: false, decorateReply: false });
    const sendIndex = (_req: FastifyRequest, reply: FastifyReply) => reply.header("Cache-Control", "no-cache").sendFile("index.html", config.distDir);
    app.get("/", (_req, reply) => reply.redirect("/pos"));
    app.get("/pos", sendIndex);
    app.get("/pos/*", sendIndex);
    app.get("/display", sendIndex);
  }

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api/")) {
      reply.code(404).send({ error: { code: "NOT_FOUND", message: "요청한 API가 없습니다." } });
      return;
    }
    reply.code(404).header("content-type", "text/plain; charset=utf-8").send("페이지를 찾을 수 없습니다.");
  });

  app.addHook("onClose", async () => {
    backup.stopAuto();
    display.dispose();
    hub.dispose();
    db.close();
  });

  return { app, ctx };
}

export function hostname(): string {
  return os.hostname();
}
