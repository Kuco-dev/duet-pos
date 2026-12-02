import { z } from "zod";
import type { Db } from "../db/database.ts";
import type { AllSettings, SettingsGroup } from "../../shared/types.ts";
import { DEFAULT_BANK_MAP, KAKAOPAY_QR_PREFIX, isValidAccountNo, normalizeAccountNo } from "../../shared/toss.ts";
import { badRequest, isValidTimeZone, nowIso } from "../util.ts";

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "색상은 #RRGGBB 형식이어야 합니다.");
const text = (max: number) => z.string().trim().max(max);

export const settingsSchemas = {
  booth: z.object({
    boothName: text(40).min(1, "부스 이름을 입력하세요."),
    eventName: text(60),
    logoPath: z.string().regex(/^branding\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,120}\.(webp|png|jpe?g)$/).nullable(),
    timeZone: z.string().refine(isValidTimeZone, "올바른 시간대가 아닙니다."),
  }),
  seller: z.object({
    theme: z.enum(["system", "light", "dark"]),
    showImages: z.boolean(),
    defaultPaymentMethod: z.enum(["cash", "transfer"]).nullable(),
    confirmCheckout: z.boolean(),
    shortcutsEnabled: z.boolean(),
  }),
  account: z.object({
    bankLabel: text(30),
    tossBank: text(30),
    accountNo: z
      .string()
      .max(40)
      .transform((v) => normalizeAccountNo(v))
      .refine((v) => v === "" || isValidAccountNo(v), "계좌번호는 숫자 6~20자리여야 합니다."),
    holder: text(30),
    tossQrEnabled: z.boolean(),
    includeAmount: z.boolean(),
    testAmount: z.number().int().min(1).max(100_000_000),
    kakaoPayQrPath: z.string().regex(/^branding\/[A-Za-z0-9._-]+\.webp$/).nullable(),
    kakaoPayQrLink: z.string().startsWith(KAKAOPAY_QR_PREFIX).max(200).nullable(),
  }),
  bankMap: z
    .array(z.object({ label: text(30).min(1), tossBank: text(30).min(1) }))
    .max(50),
  display: z.object({
    theme: z.enum(["light", "dark"]),
    bgColor: hexColor,
    accentColor: hexColor,
    showImages: z.boolean(),
    welcomeText: text(80),
    thanksText: text(80),
    thanksAnimation: z.boolean(),
    transitionMode: z.enum(["timer", "next_order", "either"]),
    autoResetSeconds: z.number().int().min(1).max(30),
    showAccountInfo: z.boolean(),
    showTossQr: z.boolean(),
    showKakaoPayQr: z.boolean(),
  }),
  security: z.object({
    autoLockMinutes: z.number().int().min(0).max(240),
    lanEnabled: z.boolean(),
  }),
  backup: z.object({
    autoBackupMinutes: z.number().int().min(0).max(240),
    keepCount: z.number().int().min(3).max(500),
  }),
  cashbox: z.object({
    openingFloat: z.number().int().min(0).max(100_000_000),
    countedCash: z.number().int().min(0).max(100_000_000).nullable(),
  }),
} satisfies { [K in SettingsGroup]: z.ZodType };

export const DEFAULT_SETTINGS: AllSettings = {
  booth: { boothName: "Duet POS", eventName: "", logoPath: null, timeZone: "Asia/Seoul" },
  seller: {
    theme: "system",
    showImages: true,
    defaultPaymentMethod: null,
    confirmCheckout: true,
    shortcutsEnabled: true,
  },
  account: {
    bankLabel: "",
    tossBank: "",
    accountNo: "",
    holder: "",
    tossQrEnabled: true,
    includeAmount: true,
    testAmount: 32000,
    kakaoPayQrPath: null,
    kakaoPayQrLink: null,
  },
  bankMap: DEFAULT_BANK_MAP,
  display: {
    theme: "dark",
    bgColor: "#0d1017",
    accentColor: "#5cc8ff",
    showImages: true,
    welcomeText: "어서 오세요! 방문해 주셔서 감사합니다.",
    thanksText: "구매해 주셔서 감사합니다! 즐거운 하루 보내세요.",
    thanksAnimation: true,
    transitionMode: "either",
    autoResetSeconds: 5,
    showAccountInfo: true,
    showTossQr: true,
    showKakaoPayQr: true,
  },
  security: { autoLockMinutes: 0, lanEnabled: true },
  backup: { autoBackupMinutes: 5, keepCount: 100 },
  cashbox: { openingFloat: 0, countedCash: null },
};

export const SETTINGS_GROUPS = Object.keys(DEFAULT_SETTINGS) as SettingsGroup[];

export class SettingsService {
  private cache: AllSettings | null = null;
  private db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  invalidate(): void {
    this.cache = null;
  }

  all(): AllSettings {
    if (this.cache) return this.cache;
    const rows = this.db.all<{ key: string; value: string }>("SELECT key, value FROM settings");
    const stored = new Map(rows.map((r) => [r.key, r.value]));
    const result = structuredClone(DEFAULT_SETTINGS) as AllSettings;
    for (const group of SETTINGS_GROUPS) {
      const raw = stored.get(group);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        const merged = Array.isArray(parsed) ? parsed : { ...(DEFAULT_SETTINGS[group] as object), ...parsed };
        const checked = settingsSchemas[group].safeParse(merged);
        if (checked.success) (result as unknown as Record<string, unknown>)[group] = checked.data;
      } catch {
        // corrupted row → keep defaults for this group
      }
    }
    this.cache = result;
    return result;
  }

  get<K extends SettingsGroup>(group: K): AllSettings[K] {
    return this.all()[group];
  }

  /** Validates a partial update, persists it, and returns [before, after]. */
  update<K extends SettingsGroup>(group: K, patch: unknown): { before: AllSettings[K]; after: AllSettings[K] } {
    const before = this.get(group);
    const merged = Array.isArray(before) ? patch : { ...(before as object), ...(patch as object) };
    const parsed = settingsSchemas[group].safeParse(merged);
    if (!parsed.success) {
      throw badRequest(parsed.error.issues[0]?.message ?? "설정 값이 올바르지 않습니다.", parsed.error.issues);
    }
    const after = parsed.data as AllSettings[K];
    this.db.run(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      group,
      JSON.stringify(after),
      nowIso(),
    );
    this.invalidate();
    return { before, after };
  }
}
