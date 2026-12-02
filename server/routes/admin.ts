import fs from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppContext } from "../app.ts";
import type { NetworkInfo, PairingInfo, SettingsGroup, StatsQuery } from "../../shared/types.ts";
import { SETTINGS_GROUPS } from "../services/settings.ts";
import { maskAccount, writeAudit } from "../services/audit.ts";
import { removeMedia, storeImage } from "../services/media.ts";
import { readPaymentQr, storePaymentQrImage } from "../services/paymentQr.ts";
import { CSV_KINDS, type CsvKind } from "../services/exports.ts";
import { checkIntegrity } from "../services/integrity.ts";
import { listLanAddresses, safeHost } from "../services/network.ts";
import { HttpError, badRequest, zonedParts } from "../util.ts";
import { readUpload } from "./catalog.ts";

const MAX_RESTORE_BYTES = 300 * 1024 * 1024;

function statsQuery(q: Record<string, string | undefined>): StatsQuery {
  const range = q.range === "today" || q.range === "yesterday" || q.range === "custom" ? q.range : "all";
  return { range, from: q.from || undefined, to: q.to || undefined };
}

function contentDisposition(filename: string): string {
  return `attachment; filename="${filename.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

async function readJsonUpload(req: FastifyRequest): Promise<unknown> {
  const file = await req.file({ limits: { fileSize: MAX_RESTORE_BYTES, files: 1 } });
  if (!file) throw badRequest("백업 파일을 선택하세요.");
  const buf = await file.toBuffer();
  if (file.file.truncated) throw new HttpError(413, "FILE_TOO_LARGE", "백업 파일이 너무 큽니다.");
  try {
    return JSON.parse(buf.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw badRequest("JSON 파일을 읽을 수 없습니다. 손상된 백업 파일일 수 있습니다.");
  }
}

export async function registerAdminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { settings, stats, exports, backup, hub, auth } = ctx;
  const seller = { preHandler: ctx.requireSeller };
  const dev = (req: FastifyRequest) => req.seller?.deviceId ?? null;

  const fileStamp = () => {
    const p = zonedParts(Date.now(), settings.get("booth").timeZone);
    return `${p.date.replaceAll("-", "")}-${String(p.hour).padStart(2, "0")}${String(p.minute).padStart(2, "0")}`;
  };

  // ─────────── Settings ───────────

  app.get("/api/settings", seller, async () => settings.all());

  app.patch<{ Params: { group: string } }>("/api/settings/:group", seller, async (req) => {
    const group = req.params.group as SettingsGroup;
    if (!SETTINGS_GROUPS.includes(group)) throw badRequest("알 수 없는 설정 그룹입니다.");
    if (group === "booth" && req.body && typeof req.body === "object" && "logoPath" in req.body) {
      throw badRequest("로고는 업로드 API로 변경하세요.");
    }
    if (group === "account" && req.body && typeof req.body === "object" && ("kakaoPayQrPath" in req.body || "kakaoPayQrLink" in req.body)) {
      throw badRequest("카카오페이 QR은 업로드 API로 변경하세요.");
    }
    const { before, after } = settings.update(group, req.body);
    const mask = (v: unknown) =>
      group === "account" ? { ...(v as object), accountNo: maskAccount((v as { accountNo: string }).accountNo) } : v;
    writeAudit(ctx.db, { action: `settings.${group}`, entity: "settings", entityId: group, before: mask(before), after: mask(after), deviceId: dev(req) });
    ctx.emitSettings([group]);
    if (group === "backup") backup.startAuto(() => settings.get("backup").autoBackupMinutes, () => settings.get("backup").keepCount);
    return settings.all();
  });

  app.post("/api/settings/logo", seller, async (req) => {
    const rel = await storeImage(ctx.config.mediaDir, "branding", await readUpload(req), { maxSize: 1024 });
    const { before, after } = settings.update("booth", { logoPath: rel });
    writeAudit(ctx.db, { action: "settings.logo", entity: "settings", entityId: "booth", before: before.logoPath, after: after.logoPath, deviceId: dev(req) });
    ctx.emitSettings(["booth"]);
    return settings.all();
  });

  app.delete("/api/settings/logo", seller, async (req) => {
    const { before } = settings.update("booth", { logoPath: null });
    writeAudit(ctx.db, { action: "settings.logo", entity: "settings", entityId: "booth", before: before.logoPath, after: null, deviceId: dev(req) });
    ctx.emitSettings(["booth"]);
    return settings.all();
  });

  // Payment QR upload: the image is decoded first, so only real KakaoPay/Toss remittance QRs are accepted.
  app.post("/api/settings/payment-qr", seller, async (req) => {
    const buffer = await readUpload(req);
    const decoded = await readPaymentQr(buffer);
    const mask = (v: { accountNo: string }) => ({ ...v, accountNo: maskAccount(v.accountNo) });
    if (decoded.kind === "kakaopay") {
      const rel = await storePaymentQrImage(ctx.config.mediaDir, buffer);
      const { before, after } = settings.update("account", { kakaoPayQrPath: rel, kakaoPayQrLink: decoded.link });
      writeAudit(ctx.db, { action: "settings.kakaopay_qr", entity: "settings", entityId: "account", before: before.kakaoPayQrPath, after: after.kakaoPayQrPath, deviceId: dev(req) });
      removeMedia(ctx.config.mediaDir, before.kakaoPayQrPath);
    } else {
      const label = settings.get("bankMap").find((b) => b.tossBank === decoded.tossBank)?.label ?? decoded.tossBank;
      const current = settings.get("account");
      const { before, after } = settings.update("account", {
        tossBank: decoded.tossBank,
        accountNo: decoded.accountNo,
        bankLabel: current.tossBank === decoded.tossBank && current.bankLabel ? current.bankLabel : label,
      });
      writeAudit(ctx.db, { action: "settings.account", entity: "settings", entityId: "account", before: mask(before), after: mask(after), reason: "토스 QR 이미지에서 계좌 불러오기", deviceId: dev(req) });
    }
    ctx.emitSettings(["account"]);
    return { kind: decoded.kind, settings: settings.all() };
  });

  app.delete("/api/settings/payment-qr/kakaopay", seller, async (req) => {
    const { before } = settings.update("account", { kakaoPayQrPath: null, kakaoPayQrLink: null });
    writeAudit(ctx.db, { action: "settings.kakaopay_qr", entity: "settings", entityId: "account", before: before.kakaoPayQrPath, after: null, deviceId: dev(req) });
    // The image is a payment link to the seller's account: removing it from settings must also take it off the public /media path.
    removeMedia(ctx.config.mediaDir, before.kakaoPayQrPath);
    ctx.emitSettings(["account"]);
    return settings.all();
  });

  // ─────────── Stats & exports ───────────

  app.get<{ Querystring: Record<string, string> }>("/api/stats", seller, async (req) => stats.compute(statsQuery(req.query)));

  app.get<{ Params: { kind: string }; Querystring: Record<string, string> }>("/api/exports/csv/:kind", seller, async (req, reply) => {
    const kind = req.params.kind as CsvKind;
    if (!CSV_KINDS.includes(kind)) throw badRequest("알 수 없는 내보내기 종류입니다.");
    const body = exports.csv(kind, statsQuery(req.query));
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", contentDisposition(`duet-${kind}-${fileStamp()}.csv`));
    return body;
  });

  app.get<{ Querystring: Record<string, string> }>("/api/exports/xlsx", seller, async (req, reply) => {
    const buf = await exports.xlsx(statsQuery(req.query));
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", contentDisposition(`duet-settlement-${fileStamp()}.xlsx`));
    return reply.send(buf);
  });

  // ─────────── Backup / restore ───────────

  app.get("/api/backups", seller, async () => ({
    files: backup.list(),
    dir: ctx.config.backupDir,
    lastAuto: backup.lastAutoBackup,
    lastError: backup.lastError,
  }));

  app.post("/api/backups", seller, async (req) => {
    const info = await backup.snapshot("manual");
    writeAudit(ctx.db, { action: "backup.create", entity: "system", after: info, deviceId: dev(req) });
    return info;
  });

  app.get<{ Params: { name: string } }>("/api/backups/:name", seller, async (req, reply) => {
    const full = backup.resolve(req.params.name);
    reply.header("Content-Type", "application/octet-stream");
    reply.header("Content-Disposition", contentDisposition(req.params.name));
    return reply.send(fs.createReadStream(full));
  });

  app.get<{ Querystring: { media?: string } }>("/api/backup/export", seller, async (req, reply) => {
    const data = backup.exportJson(req.query.media !== "0");
    writeAudit(ctx.db, { action: "backup.export", entity: "system", after: { includesMedia: data.includesMedia }, deviceId: dev(req) });
    reply.header("Content-Type", "application/json; charset=utf-8");
    reply.header("Content-Disposition", contentDisposition(`duet-pos-backup-${fileStamp()}.json`));
    return JSON.stringify(data);
  });

  app.post("/api/backup/preview", seller, async (req) => backup.preview(await readJsonUpload(req)));

  app.post("/api/backup/restore", seller, async (req) => {
    const result = await backup.restore(await readJsonUpload(req), dev(req));
    settings.invalidate();
    const snapshot = ctx.cart.snapshot();
    hub.toSellers({ type: "catalog.updated" });
    ctx.emitSettings([...SETTINGS_GROUPS]);
    ctx.emitCart(snapshot, "cart.updated");
    return result;
  });

  app.get("/api/integrity", seller, async () => checkIntegrity(ctx.db));

  // ─────────── Network / customer display pairing ───────────

  const networkInfo = (): NetworkInfo => {
    const addresses = listLanAddresses();
    const selected =
      ctx.network.selected && addresses.some((a) => a.address === ctx.network.selected) ? ctx.network.selected : (addresses[0]?.address ?? null);
    return {
      port: ctx.network.port,
      lanEnabled: settings.get("security").lanEnabled,
      boundHost: ctx.network.boundHost,
      addresses,
      selectedAddress: selected,
    };
  };

  app.get("/api/network", seller, async () => networkInfo());

  app.put<{ Body: { address: string } }>("/api/network/selected", seller, async (req) => {
    const address = req.body?.address;
    if (!listLanAddresses().some((a) => a.address === address)) throw badRequest("이 노트북의 IP 주소가 아닙니다.");
    ctx.network.selected = address;
    return networkInfo();
  });

  // Over an HTTPS tunnel the tablet must open the same public address the seller is using; otherwise the LAN address.
  const pairingInfo = (req: FastifyRequest, p: { code: string; token: string; expiresAt: string }): PairingInfo => {
    const net = networkInfo();
    const host = safeHost(req.headers.host);
    const base = req.clientInfo.https && host ? `https://${host}` : `http://${net.selectedAddress ?? "localhost"}:${net.port}`;
    return { code: p.code, expiresAt: p.expiresAt, url: `${base}/display?pair=${p.token}` };
  };

  app.get("/api/displays", seller, async (req) => {
    const pairing = auth.currentPairing();
    return { displays: hub.displayClients(), pairing: pairing ? pairingInfo(req, pairing) : null };
  });

  app.post("/api/displays/pairing", seller, async (req) => pairingInfo(req, auth.createPairingCode()));

  app.delete<{ Params: { id: string } }>("/api/displays/:id", seller, async (req) => {
    auth.revokeDisplay(req.params.id);
    hub.closeSession(req.params.id);
    hub.onDisplayChange();
    return { displays: hub.displayClients() };
  });

  // Read-only state for the paired customer display (or a seller preview).
  app.get("/api/display/state", async (req) => {
    if (!req.display && !(req.seller && !req.seller.lockedAt)) {
      throw new HttpError(401, "DISPLAY_NOT_PAIRED", "구매자 디스플레이가 연결되지 않았습니다.");
    }
    return ctx.display.state();
  });

  // ─────────── Local process control (stop.bat) ───────────

  app.post("/api/system/shutdown", async (req, reply) => {
    await ctx.requireLocal(req, reply);
    if (!ctx.runtimeToken || req.headers["x-runtime-token"] !== ctx.runtimeToken) {
      throw new HttpError(403, "FORBIDDEN", "허용되지 않은 요청입니다.");
    }
    reply.send({ ok: true });
    setTimeout(() => void ctx.shutdown().then(() => process.exit(0)), 100);
    return reply;
  });
}
