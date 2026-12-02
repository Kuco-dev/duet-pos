import crypto from "node:crypto";

export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, "BAD_REQUEST", message, details);
export const notFound = (message = "대상을 찾을 수 없습니다.") => new HttpError(404, "NOT_FOUND", message);
export const conflict = (code: string, message: string, details?: unknown) => new HttpError(409, code, message, details);

export function nowIso(): string {
  return new Date().toISOString();
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function dtf(timeZone: string): Intl.DateTimeFormat {
  let f = dtfCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    dtfCache.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    dtf(timeZone);
    return true;
  } catch {
    return false;
  }
}

interface ZonedParts {
  date: string;
  hour: number;
  minute: number;
  second: number;
}

export function zonedParts(utcMs: number, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(dtf(timeZone).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function offsetMs(utcMs: number, timeZone: string): number {
  const p = zonedParts(utcMs, timeZone);
  const [y, m, d] = p.date.split("-").map(Number);
  return Date.UTC(y, m - 1, d, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000;
}

/** UTC instant of local midnight for a YYYY-MM-DD date in the given zone. */
export function zonedDayStartMs(date: string, timeZone: string): number {
  const guess = Date.parse(`${date}T00:00:00Z`);
  const first = guess - offsetMs(guess, timeZone);
  const second = guess - offsetMs(first, timeZone);
  return second;
}

export function addDays(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function isDateString(value: unknown): value is string {
  // The year is bounded so that adding a day can never leave the four-digit range the range helpers slice on.
  return typeof value === "string" && /^(19|20)\d{2}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}

/** Inclusive local-date range → half-open UTC ISO range. */
export function dateRangeToUtc(
  from: string | undefined,
  to: string | undefined,
  timeZone: string,
): { fromIso: string | null; toIso: string | null } {
  return {
    fromIso: from ? new Date(zonedDayStartMs(from, timeZone)).toISOString() : null,
    toIso: to ? new Date(zonedDayStartMs(addDays(to, 1), timeZone)).toISOString() : null,
  };
}

export function deviceLabelFromUserAgent(ua: string | undefined): string {
  if (!ua) return "알 수 없는 기기";
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? /Mobile/.test(ua)
          ? "Android 폰"
          : "Android 태블릿"
        : /Windows/.test(ua)
          ? "Windows"
          : /Mac OS X/.test(ua)
            ? "Mac"
            : /Linux/.test(ua)
              ? "Linux"
              : "기기";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /SamsungBrowser/.test(ua)
      ? "Samsung Internet"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  return `${os} · ${browser}`;
}
