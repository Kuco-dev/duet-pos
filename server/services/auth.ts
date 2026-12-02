import crypto from "node:crypto";
import { promisify } from "node:util";
import type { Db } from "../db/database.ts";
import { HttpError, badRequest, nowIso, randomToken, sha256 } from "../util.ts";
import { writeAudit } from "./audit.ts";

const scrypt = promisify(crypto.scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 64 };
const SESSION_DAYS = 30;
const PAIRING_MINUTES = 10;

export const SELLER_COOKIE = "pos_seller";
export const DISPLAY_COOKIE = "pos_display";

export interface SellerSession {
  id: string;
  csrfToken: string;
  deviceId: string;
  deviceLabel: string;
  lastActiveAt: string;
  lockedAt: string | null;
}

export interface DisplaySession {
  id: string;
  deviceLabel: string;
}

interface SessionRow {
  id: string;
  csrf_token: string;
  device_id: string;
  device_label: string;
  last_active_at: string;
  locked_at: string | null;
  expires_at: string;
  revoked_at: string | null;
}

/** Applies to new PINs only; a shorter PIN set by an earlier version can still log in. */
export function validatePin(pin: unknown): string {
  if (typeof pin !== "string" || !/^[0-9]{6,8}$/.test(pin)) {
    throw badRequest("PIN은 6~8자리 숫자여야 합니다.");
  }
  return pin;
}

export async function hashPin(pin: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pin, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * 1024 * 1024 });
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, saltB64, keyB64] = stored.split("$");
  if (algo !== "scrypt") return false;
  const expected = Buffer.from(keyB64, "base64");
  const key = await scrypt(pin, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 128 * 1024 * 1024,
  });
  return crypto.timingSafeEqual(key, expected);
}

export interface AttemptClient {
  key: string;
  /** Shared ceiling this attempt counts against; null for the laptop itself and for devices that already hold a session. */
  pool: "lan" | "remote" | null;
  ip: string | null;
}

const POOL_WINDOW_MS = 10 * 60_000;
const POOL_LIMIT = { lan: 30, remote: 10 } as const;
const MAX_PIN_QUEUE = 50;

const tooManyAttempts = (wait: number, message = `PIN 입력 시도가 너무 많습니다. ${wait}초 후 다시 시도하세요.`) =>
  new HttpError(429, "TOO_MANY_ATTEMPTS", message, { retryAfter: wait });

/**
 * Exponential backoff per client plus a shared ceiling, since one shared PIN guards every device.
 * LAN and internet failures are counted separately so strangers on the internet cannot lock out the booth.
 */
export class LoginLimiter {
  private perClient = new Map<string, { failures: number; until: number }>();
  private pools: Record<"lan" | "remote", number[]> = { lan: [], remote: [] };

  retryAfter(client: AttemptClient, now = Date.now()): number {
    const entry = this.perClient.get(client.key);
    const own = entry && entry.until > now ? Math.ceil((entry.until - now) / 1000) : 0;
    if (!client.pool) return own;
    const recent = (this.pools[client.pool] = this.pools[client.pool].filter((t) => now - t < POOL_WINDOW_MS));
    const shared = recent.length >= POOL_LIMIT[client.pool] ? Math.ceil((recent[0] + POOL_WINDOW_MS - now) / 1000) : 0;
    return Math.max(own, shared);
  }

  fail(client: AttemptClient, now = Date.now()): void {
    const entry = this.perClient.get(client.key) ?? { failures: 0, until: 0 };
    entry.failures += 1;
    if (entry.failures >= 5) {
      entry.until = now + Math.min(30_000 * 2 ** (entry.failures - 5), 15 * 60_000);
    }
    this.perClient.set(client.key, entry);
    if (client.pool) this.pools[client.pool].push(now);
  }

  succeed(client: AttemptClient): void {
    this.perClient.delete(client.key);
  }
}

export class AuthService {
  private db: Db;
  readonly limiter = new LoginLimiter();
  readonly pairLimiter = new LoginLimiter();
  private pairing: { code: string; token: string; expiresAt: number } | null = null;
  private pinTurn: Promise<void> = Promise.resolve();
  private pinWaiting = 0;
  private getAutoLockMinutes: () => number;

  constructor(db: Db, getAutoLockMinutes: () => number) {
    this.db = db;
    this.getAutoLockMinutes = getAutoLockMinutes;
  }

  private pinHash(): string | null {
    return this.db.get<{ value: string }>("SELECT value FROM auth_secrets WHERE key = 'pin_hash'")?.value ?? null;
  }

  isPinConfigured(): boolean {
    return this.pinHash() !== null;
  }

  async setupPin(pin: string): Promise<void> {
    if (this.isPinConfigured()) throw new HttpError(409, "PIN_EXISTS", "PIN이 이미 설정되어 있습니다.");
    validatePin(pin);
    const hash = await hashPin(pin);
    this.db.tx(() => {
      this.db.run("INSERT INTO auth_secrets (key, value, updated_at) VALUES ('pin_hash', ?, ?)", hash, nowIso());
      writeAudit(this.db, { action: "auth.pin_setup", entity: "auth" });
    });
  }

  /** Verifications run one at a time: parallel requests must not all pass the limiter before the first failure is recorded. */
  async checkPin(pin: unknown, client: AttemptClient): Promise<void> {
    const wait = this.limiter.retryAfter(client);
    if (wait > 0) throw tooManyAttempts(wait);
    // A PIN shorter than 6 digits can be guessed within the internet-side attempt limit, so it is never tried there.
    if (client.pool === "remote" && typeof pin === "string" && /^[0-9]{4,5}$/.test(pin)) {
      throw new HttpError(400, "PIN_TOO_SHORT", "인터넷으로 접속할 때는 6자리 이상의 PIN만 사용할 수 있습니다. 노트북에서 PIN을 6자리 이상으로 바꾸세요.");
    }
    if (this.pinWaiting >= MAX_PIN_QUEUE) throw tooManyAttempts(1);
    this.pinWaiting += 1;
    const turn = this.pinTurn;
    let done!: () => void;
    this.pinTurn = new Promise<void>((resolve) => (done = resolve));
    try {
      await turn;
      await this.verifyAttempt(pin, client);
    } finally {
      this.pinWaiting -= 1;
      done();
    }
  }

  private async verifyAttempt(pin: unknown, client: AttemptClient): Promise<void> {
    const wait = this.limiter.retryAfter(client);
    if (wait > 0) throw tooManyAttempts(wait);
    const stored = this.pinHash();
    if (!stored) throw new HttpError(409, "PIN_NOT_SET", "PIN이 아직 설정되지 않았습니다.");
    const ok = typeof pin === "string" && /^[0-9]{4,8}$/.test(pin) && (await verifyPin(pin, stored));
    if (!ok) {
      this.limiter.fail(client);
      writeAudit(this.db, { action: "auth.login_failed", entity: "auth", after: { ip: client.ip, via: client.pool ?? "trusted" } });
      throw new HttpError(401, "INVALID_PIN", "PIN이 올바르지 않습니다.", { retryAfter: this.limiter.retryAfter(client) });
    }
    this.limiter.succeed(client);
  }

  async changePin(currentPin: unknown, newPin: unknown, client: AttemptClient, keepSessionId: string): Promise<void> {
    await this.checkPin(currentPin, client);
    const hash = await hashPin(validatePin(newPin));
    this.db.tx(() => {
      this.db.run("UPDATE auth_secrets SET value = ?, updated_at = ? WHERE key = 'pin_hash'", hash, nowIso());
      this.db.run("UPDATE auth_sessions SET revoked_at = ? WHERE id <> ? AND revoked_at IS NULL", nowIso(), keepSessionId);
      writeAudit(this.db, { action: "auth.pin_change", entity: "auth", deviceId: keepSessionId });
    });
  }

  createSellerSession(deviceLabel: string, ip: string | null, deviceId: string | null): { token: string; session: SellerSession } {
    const token = randomToken();
    const id = randomToken(12);
    const now = nowIso();
    const session: SellerSession = {
      id,
      csrfToken: randomToken(24),
      deviceId: deviceId && /^[A-Za-z0-9_-]{8,64}$/.test(deviceId) ? deviceId : randomToken(12),
      deviceLabel,
      lastActiveAt: now,
      lockedAt: null,
    };
    this.db.run(
      `INSERT INTO auth_sessions (id, token_hash, csrf_token, device_id, device_label, ip, created_at, last_active_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      sha256(token),
      session.csrfToken,
      session.deviceId,
      deviceLabel,
      ip,
      now,
      now,
      new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString(),
    );
    return { token, session };
  }

  /** Returns the session even when locked; callers decide whether a locked session may proceed. */
  sellerSession(token: string | undefined): SellerSession | null {
    if (!token) return null;
    const row = this.db.get<SessionRow>("SELECT * FROM auth_sessions WHERE token_hash = ?", sha256(token));
    if (!row || row.revoked_at || row.expires_at < nowIso()) return null;
    let lockedAt = row.locked_at;
    const autoLock = this.getAutoLockMinutes();
    if (!lockedAt && autoLock > 0 && Date.now() - Date.parse(row.last_active_at) > autoLock * 60_000) {
      lockedAt = nowIso();
      this.db.run("UPDATE auth_sessions SET locked_at = ? WHERE id = ?", lockedAt, row.id);
    }
    return {
      id: row.id,
      csrfToken: row.csrf_token,
      deviceId: row.device_id,
      deviceLabel: row.device_label,
      lastActiveAt: row.last_active_at,
      lockedAt,
    };
  }

  sessionById(id: string): SellerSession | null {
    const row = this.db.get<SessionRow>("SELECT * FROM auth_sessions WHERE id = ?", id);
    if (!row || row.revoked_at || row.expires_at < nowIso()) return null;
    return {
      id: row.id,
      csrfToken: row.csrf_token,
      deviceId: row.device_id,
      deviceLabel: row.device_label,
      lastActiveAt: row.last_active_at,
      lockedAt: row.locked_at,
    };
  }

  /** True while a seller session may read sales data: not revoked, not expired, not locked and not past the auto-lock time. */
  sessionReadable(id: string): boolean {
    const row = this.db.get<SessionRow>("SELECT * FROM auth_sessions WHERE id = ?", id);
    if (!row || row.revoked_at || row.expires_at < nowIso() || row.locked_at) return false;
    const autoLock = this.getAutoLockMinutes();
    return !(autoLock > 0 && Date.now() - Date.parse(row.last_active_at) > autoLock * 60_000);
  }

  displayActive(id: string): boolean {
    return !!this.db.get("SELECT 1 FROM display_sessions WHERE id = ? AND revoked_at IS NULL", id);
  }

  /** Throttled to one write per 20s per session. */
  touch(session: SellerSession): void {
    if (Date.now() - Date.parse(session.lastActiveAt) < 20_000) return;
    this.db.run("UPDATE auth_sessions SET last_active_at = ? WHERE id = ?", nowIso(), session.id);
  }

  lock(sessionId: string): void {
    this.db.run("UPDATE auth_sessions SET locked_at = ? WHERE id = ? AND locked_at IS NULL", nowIso(), sessionId);
  }

  unlock(sessionId: string): void {
    this.db.run("UPDATE auth_sessions SET locked_at = NULL, last_active_at = ? WHERE id = ?", nowIso(), sessionId);
  }

  revokeSeller(sessionId: string): void {
    this.db.run("UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", nowIso(), sessionId);
  }

  /** Used by the local reset-pin script. Sales data is untouched. */
  static resetPin(db: Db): void {
    db.tx(() => {
      db.run("DELETE FROM auth_secrets WHERE key = 'pin_hash'");
      db.run("UPDATE auth_sessions SET revoked_at = ? WHERE revoked_at IS NULL", nowIso());
      writeAudit(db, { action: "auth.pin_reset", entity: "auth", reason: "local reset-pin script" });
    });
  }

  // ─────────── Customer display pairing ───────────

  /** The 6-digit code is for typing; the QR carries the long token, which cannot be guessed and so needs no attempt limit. */
  createPairingCode(): { code: string; token: string; expiresAt: string } {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = Date.now() + PAIRING_MINUTES * 60_000;
    this.pairing = { code, token: randomToken(16), expiresAt };
    return { code, token: this.pairing.token, expiresAt: new Date(expiresAt).toISOString() };
  }

  currentPairing(): { code: string; token: string; expiresAt: string } | null {
    if (!this.pairing || this.pairing.expiresAt < Date.now()) return null;
    return { code: this.pairing.code, token: this.pairing.token, expiresAt: new Date(this.pairing.expiresAt).toISOString() };
  }

  pairDisplay(secret: unknown, deviceLabel: string, ip: string | null, client: AttemptClient): { token: string; session: DisplaySession } {
    const pairing = this.currentPairing();
    const matches = (expected: string | undefined) =>
      !!expected && typeof secret === "string" && secret.length === expected.length && crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(expected));
    const invalid = () =>
      new HttpError(401, "INVALID_PAIRING_CODE", "연결 코드가 올바르지 않거나 만료되었습니다. 판매자 화면에서 새 QR을 표시하세요.");
    if (typeof secret === "string" && secret.length > 6) {
      if (!matches(pairing?.token)) throw invalid();
    } else {
      const wait = this.pairLimiter.retryAfter(client);
      if (wait > 0) throw tooManyAttempts(wait, `시도가 너무 많습니다. ${wait}초 후 다시 시도하세요.`);
      if (!matches(pairing?.code)) {
        this.pairLimiter.fail(client);
        writeAudit(this.db, { action: "display.pair_failed", entity: "auth", after: { ip: client.ip, via: client.pool ?? "trusted" } });
        throw invalid();
      }
      this.pairLimiter.succeed(client);
    }
    this.pairing = null;
    const token = randomToken();
    const id = randomToken(12);
    const now = nowIso();
    this.db.run(
      "INSERT INTO display_sessions (id, token_hash, device_label, ip, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      sha256(token),
      deviceLabel,
      ip,
      now,
      now,
    );
    writeAudit(this.db, { action: "display.pair", entity: "display_session", entityId: id, after: { deviceLabel, ip } });
    return { token, session: { id, deviceLabel } };
  }

  displaySession(token: string | undefined): DisplaySession | null {
    if (!token) return null;
    const row = this.db.get<{ id: string; device_label: string; revoked_at: string | null }>(
      "SELECT id, device_label, revoked_at FROM display_sessions WHERE token_hash = ?",
      sha256(token),
    );
    if (!row || row.revoked_at) return null;
    return { id: row.id, deviceLabel: row.device_label };
  }

  touchDisplay(id: string): void {
    this.db.run("UPDATE display_sessions SET last_seen_at = ? WHERE id = ?", nowIso(), id);
  }

  listDisplaySessions(): { id: string; device_label: string; ip: string | null; created_at: string; last_seen_at: string }[] {
    return this.db.all("SELECT id, device_label, ip, created_at, last_seen_at FROM display_sessions WHERE revoked_at IS NULL ORDER BY last_seen_at DESC");
  }

  revokeDisplay(id: string): void {
    this.db.tx(() => {
      this.db.run("UPDATE display_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", nowIso(), id);
      writeAudit(this.db, { action: "display.revoke", entity: "display_session", entityId: id });
    });
  }
}
