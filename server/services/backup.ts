import fs from "node:fs";
import path from "node:path";
import { backup as sqliteBackup } from "node:sqlite";
import sharp from "sharp";
import type { Db } from "../db/database.ts";
import type { BackupFileInfo, IntegrityReport } from "../../shared/types.ts";
import { LATEST_SCHEMA_VERSION } from "../db/migrations.ts";
import { hasCredentials, stripCredentials } from "../db/scrub.ts";
import { HttpError, badRequest, nowIso } from "../util.ts";
import { checkIntegrity } from "./integrity.ts";
import { MAX_UPLOAD_BYTES, MEDIA_NAME, listMediaFiles, resolveMediaPath } from "./media.ts";
import { writeAudit } from "./audit.ts";

export const BACKUP_FORMAT = "duet-pos-backup";
export const BACKUP_FORMAT_VERSION = 1;

/** Restored in this order (parents first); deleted in reverse. Auth/session tables are intentionally excluded. */
export const BACKUP_TABLES = [
  "settings",
  "categories",
  "products",
  "product_variants",
  "carts",
  "cart_items",
  "orders",
  "order_items",
  "order_revisions",
  "payment_adjustments",
  "payments",
  "refunds",
  "refund_items",
  "audit_logs",
] as const;

const MAX_MEDIA_BYTES = 200 * 1024 * 1024;
// Bundled catalogue images are copied as they are, so the per-file ceiling is looser than the upload limit.
const MAX_RESTORE_IMAGE_BYTES = 4 * MAX_UPLOAD_BYTES;
const RESTORABLE_IMAGE_FORMATS = new Set(["jpeg", "png", "webp"]);

export interface BackupJson {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  schemaVersion: number;
  app: string;
  createdAt: string;
  includesMedia: boolean;
  containsAccountInfo: boolean;
  tables: Record<string, Record<string, unknown>[]>;
  media: Record<string, string>;
}

export interface RestorePreview {
  ok: true;
  createdAt: string;
  schemaVersion: number;
  counts: Record<string, number>;
  mediaFiles: number;
  containsAccountInfo: boolean;
}

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

export class BackupService {
  private db: Db;
  private backupDir: string;
  private mediaDir: string;
  private timer: NodeJS.Timeout | null = null;
  private lastBackupCounter = -1;
  private running = false;
  lastAutoBackup: { at: string; file: string } | null = null;
  lastError: string | null = null;

  constructor(db: Db, backupDir: string, mediaDir: string) {
    this.db = db;
    this.backupDir = backupDir;
    this.mediaDir = mediaDir;
  }

  /** Consistent online snapshot via the SQLite backup API (never a raw copy of a WAL database). */
  async snapshot(kind: BackupFileInfo["kind"]): Promise<BackupFileInfo> {
    const name = `pos-${kind}-${stamp()}-${Math.random().toString(36).slice(2, 6)}.sqlite`;
    const dest = path.join(this.backupDir, name);
    // Written under a name the backup list and download route do not recognise until the credentials are gone.
    const partial = `${dest}.partial`;
    try {
      await sqliteBackup(this.db.raw, partial);
      // The copy is a full database, so the PIN hash and sessions are removed before the file can be downloaded or carried away.
      const check = stripCredentials(partial);
      if (check !== "ok") throw new Error(`백업 파일 검증 실패: ${check}`);
      fs.renameSync(partial, dest);
    } finally {
      for (const f of [partial, `${partial}-wal`, `${partial}-shm`, `${partial}-journal`]) fs.rmSync(f, { force: true });
    }
    return this.info(name)!;
  }

  /**
   * Snapshots made before 1.2.1 still carry the PIN hash and sessions. Each one is rewritten once, on a temporary copy
   * that replaces the original only after it passes the integrity check; the file time is kept so pruning order is unchanged.
   */
  scrubExisting(): number {
    let cleaned = 0;
    for (const b of this.list()) {
      if (!b.name.endsWith(".sqlite")) continue;
      const full = path.join(this.backupDir, b.name);
      const tmp = `${full}.scrub`;
      try {
        if (!hasCredentials(full)) continue;
        const st = fs.statSync(full);
        fs.copyFileSync(full, tmp);
        const check = stripCredentials(tmp);
        if (check !== "ok") throw new Error(check);
        fs.utimesSync(tmp, st.atime, st.mtime);
        fs.renameSync(tmp, full);
        // Side files of the replaced WAL-mode original no longer belong to anything.
        for (const f of [`${full}-wal`, `${full}-shm`]) fs.rmSync(f, { force: true });
        cleaned += 1;
      } catch (e) {
        this.lastError = `이전 백업 파일(${b.name})에서 로그인 정보를 지우지 못했습니다: ${(e as Error).message}`;
      } finally {
        for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`, `${tmp}-journal`]) fs.rmSync(f, { force: true });
      }
    }
    return cleaned;
  }

  private info(name: string): BackupFileInfo | null {
    const full = path.join(this.backupDir, name);
    if (!fs.existsSync(full)) return null;
    const m = /^pos-(auto|manual|pre-restore)-/.exec(name);
    const st = fs.statSync(full);
    return { name, kind: (m?.[1] as BackupFileInfo["kind"]) ?? "manual", size: st.size, createdAt: st.mtime.toISOString() };
  }

  list(): BackupFileInfo[] {
    if (!fs.existsSync(this.backupDir)) return [];
    return fs
      .readdirSync(this.backupDir)
      .filter((f) => /^pos-[a-z-]+-[0-9-]+-[a-z0-9]+\.(sqlite|json)$/.test(f))
      .map((f) => this.info(f)!)
      .filter(Boolean)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  resolve(name: string): string {
    if (!/^pos-[a-z-]+-[0-9-]+-[a-z0-9]+\.(sqlite|json)$/.test(name)) throw badRequest("잘못된 백업 파일 이름입니다.");
    const full = path.join(this.backupDir, name);
    if (!fs.existsSync(full)) throw new HttpError(404, "NOT_FOUND", "백업 파일을 찾을 수 없습니다.");
    return full;
  }

  prune(keepCount: number): void {
    const autos = this.list().filter((b) => b.kind === "auto");
    for (const b of autos.slice(keepCount)) fs.rmSync(path.join(this.backupDir, b.name), { force: true });
  }

  startAuto(getMinutes: () => number, getKeep: () => number): void {
    this.stopAuto();
    const tick = async () => {
      const minutes = getMinutes();
      this.timer = setTimeout(tick, Math.max(minutes, 1) * 60_000);
      this.timer.unref();
      if (minutes <= 0 || this.running || this.db.writeCounter === this.lastBackupCounter) return;
      this.running = true;
      try {
        const counter = this.db.writeCounter;
        const info = await this.snapshot("auto");
        this.lastBackupCounter = counter;
        this.lastAutoBackup = { at: nowIso(), file: info.name };
        this.lastError = null;
        this.prune(getKeep());
      } catch (e) {
        this.lastError = (e as Error).message;
      } finally {
        this.running = false;
      }
    };
    this.timer = setTimeout(tick, Math.max(getMinutes(), 1) * 60_000);
    this.timer.unref();
  }

  stopAuto(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ─────────── JSON export / restore ───────────

  exportJson(includeMedia: boolean): BackupJson {
    const tables: BackupJson["tables"] = {};
    for (const t of BACKUP_TABLES) tables[t] = this.db.all(`SELECT * FROM ${t} ORDER BY rowid`);
    const media: Record<string, string> = {};
    if (includeMedia) {
      let total = 0;
      for (const rel of listMediaFiles(this.mediaDir)) {
        const full = resolveMediaPath(this.mediaDir, rel);
        if (!full) continue;
        const buf = fs.readFileSync(full);
        total += buf.length;
        if (total > MAX_MEDIA_BYTES) break;
        media[rel] = buf.toString("base64");
      }
    }
    const account = tables.settings?.find((r) => r.key === "account");
    const containsAccountInfo = !!account && /"accountNo":"\d+/.test(String(account.value));
    return {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      schemaVersion: LATEST_SCHEMA_VERSION,
      app: "duet-pos",
      createdAt: nowIso(),
      includesMedia: includeMedia,
      containsAccountInfo,
      tables,
      media,
    };
  }

  private parse(raw: unknown): BackupJson {
    if (!raw || typeof raw !== "object") throw badRequest("백업 파일 형식이 올바르지 않습니다.");
    const b = raw as Partial<BackupJson>;
    if (b.format !== BACKUP_FORMAT) throw badRequest("Duet POS 백업 파일이 아닙니다.");
    if (b.formatVersion !== BACKUP_FORMAT_VERSION) throw badRequest("지원하지 않는 백업 형식 버전입니다.");
    if (typeof b.schemaVersion !== "number" || b.schemaVersion > LATEST_SCHEMA_VERSION) {
      throw badRequest("이 프로그램보다 새로운 버전에서 만든 백업입니다. 프로그램을 업데이트하세요.");
    }
    if (b.schemaVersion < LATEST_SCHEMA_VERSION) {
      throw badRequest(`스키마 v${b.schemaVersion} 백업은 이 버전(v${LATEST_SCHEMA_VERSION})에서 직접 복원할 수 없습니다.`);
    }
    if (!b.tables || typeof b.tables !== "object") throw badRequest("백업 데이터가 비어 있습니다.");
    for (const t of BACKUP_TABLES) {
      if (!Array.isArray(b.tables[t])) throw badRequest(`백업에 ${t} 데이터가 없습니다.`);
    }
    if (b.media !== undefined && (!b.media || typeof b.media !== "object" || Array.isArray(b.media))) throw badRequest("백업 이미지 데이터가 올바르지 않습니다.");
    for (const [rel, value] of Object.entries(b.media ?? {})) {
      if (!MEDIA_NAME.test(rel)) throw badRequest(`허용되지 않는 이미지 경로입니다: ${rel}`);
      if (typeof value !== "string") throw badRequest(`백업 이미지 데이터가 올바르지 않습니다: ${rel}`);
    }
    return b as BackupJson;
  }

  /**
   * Media files are served to the public customer display, so a backup may only bring in real images.
   * Each entry is decoded and inspected before anything is written to disk.
   */
  private async decodeMedia(backup: BackupJson): Promise<Map<string, Buffer>> {
    const files = new Map<string, Buffer>();
    let total = 0;
    for (const [rel, b64] of Object.entries(backup.media ?? {})) {
      const buf = Buffer.from(b64, "base64");
      total += buf.length;
      if (buf.length > MAX_RESTORE_IMAGE_BYTES || total > MAX_MEDIA_BYTES) throw badRequest(`백업에 들어 있는 이미지가 너무 큽니다: ${rel}`);
      let format: string | undefined;
      try {
        format = (await sharp(buf, { limitInputPixels: 40_000_000 }).metadata()).format;
      } catch {
        format = undefined;
      }
      if (!format || !RESTORABLE_IMAGE_FORMATS.has(format)) throw badRequest(`백업에 이미지가 아닌 파일이 들어 있습니다: ${rel}`);
      files.set(rel, buf);
    }
    return files;
  }

  /**
   * Loads the backup into an attached scratch database and runs the full integrity check there,
   * so a corrupted or inconsistent file is rejected before live data is touched.
   */
  private stage(backup: BackupJson): IntegrityReport {
    const stagePath = path.join(this.backupDir, `.stage-${process.pid}-${Date.now()}.sqlite`);
    this.db.exec(`ATTACH DATABASE '${stagePath.replaceAll("'", "''")}' AS stage`);
    try {
      const ddl = this.db.all<{ sql: string; type: string }>(
        "SELECT type, sql FROM main.sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END",
      );
      for (const d of ddl) {
        // Index targets stay unqualified: SQLite resolves them inside the index's own schema.
        this.db.exec(d.sql.replace(/^CREATE (UNIQUE )?(TABLE|INDEX) (IF NOT EXISTS )?/i, (_m, u, kind) => `CREATE ${u ?? ""}${kind} stage.`));
      }
      this.db.tx(() => this.insertTables("stage", backup));
      return checkIntegrity(this.db, "stage");
    } finally {
      this.db.exec("DETACH DATABASE stage");
      fs.rmSync(stagePath, { force: true });
      fs.rmSync(`${stagePath}-wal`, { force: true });
      fs.rmSync(`${stagePath}-shm`, { force: true });
    }
  }

  private insertTables(schema: string, backup: BackupJson): void {
    for (const t of BACKUP_TABLES) {
      const columns = this.db.all<{ name: string }>(`PRAGMA main.table_info(${t})`).map((c) => c.name);
      const colSet = new Set(columns);
      for (const row of backup.tables[t]) {
        if (!row || typeof row !== "object") throw badRequest(`${t} 데이터 형식이 올바르지 않습니다.`);
        const keys = Object.keys(row);
        for (const k of keys) if (!colSet.has(k)) throw badRequest(`${t}에 알 수 없는 열(${k})이 있습니다.`);
        const values = keys.map((k) => {
          const v = (row as Record<string, unknown>)[k];
          if (v === null || typeof v === "number" || typeof v === "string") return v;
          throw badRequest(`${t}.${k} 값 형식이 올바르지 않습니다.`);
        });
        this.db.run(
          `INSERT INTO ${schema}.${t} (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
          ...(values as (string | number | null)[]),
        );
      }
    }
  }

  async preview(raw: unknown): Promise<RestorePreview> {
    const backup = this.parse(raw);
    await this.decodeMedia(backup);
    const report = this.stage(backup);
    if (!report.ok) {
      throw new HttpError(422, "BACKUP_INVALID", "백업 데이터의 무결성 검사에 실패했습니다.", report);
    }
    return {
      ok: true,
      createdAt: backup.createdAt,
      schemaVersion: backup.schemaVersion,
      counts: Object.fromEntries(BACKUP_TABLES.map((t) => [t, backup.tables[t].length])),
      mediaFiles: Object.keys(backup.media ?? {}).length,
      containsAccountInfo: !!backup.containsAccountInfo,
    };
  }

  /**
   * Validates, snapshots current data, then swaps all tables in one transaction.
   * Any failure rolls back and leaves the live database exactly as it was.
   */
  async restore(raw: unknown, deviceId: string | null): Promise<{ preRestoreBackup: string; report: IntegrityReport }> {
    const backup = this.parse(raw);
    const media = await this.decodeMedia(backup);
    const staged = this.stage(backup);
    if (!staged.ok) throw new HttpError(422, "BACKUP_INVALID", "백업 데이터의 무결성 검사에 실패했습니다.", staged);

    const pre = await this.snapshot("pre-restore");
    const writtenMedia: string[] = [];
    try {
      for (const [rel, buf] of media) {
        const full = resolveMediaPath(this.mediaDir, rel);
        if (!full || fs.existsSync(full)) continue;
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, buf);
        writtenMedia.push(full);
      }
      this.db.tx(() => {
        for (const t of [...BACKUP_TABLES].reverse()) this.db.run(`DELETE FROM ${t}`);
        this.insertTables("main", backup);
        const check = checkIntegrity(this.db);
        if (!check.ok) throw new HttpError(422, "BACKUP_INVALID", "복원 후 무결성 검사에 실패했습니다.", check);
        writeAudit(this.db, {
          action: "backup.restore",
          entity: "system",
          after: { createdAt: backup.createdAt, counts: Object.fromEntries(BACKUP_TABLES.map((t) => [t, backup.tables[t].length])) },
          reason: `복원 전 백업: ${pre.name}`,
          deviceId,
        });
      });
    } catch (e) {
      for (const f of writtenMedia) fs.rmSync(f, { force: true });
      throw e;
    }
    this.db.clearCache();
    return { preRestoreBackup: pre.name, report: checkIntegrity(this.db) };
  }
}
