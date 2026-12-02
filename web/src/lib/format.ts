export const won = (n: number | null | undefined): string => (n == null ? "-" : `${n.toLocaleString("ko-KR")}원`);
export const num = (n: number | null | undefined): string => (n == null ? "-" : n.toLocaleString("ko-KR"));
export const pct = (ratio: number): string => `${(ratio * 100).toFixed(ratio >= 0.1 ? 0 : 1)}%`;

export const signedWon = (n: number): string => (n > 0 ? `+${won(n)}` : n < 0 ? `−${won(-n)}` : won(0));

const TZ = "Asia/Seoul";

export function dateTime(iso: string | null | undefined, timeZone = TZ): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

export function timeOnly(iso: string | null | undefined, timeZone = TZ): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("ko-KR", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}

export function fullDateTime(iso: string | null | undefined, timeZone = TZ): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

export function todayLocal(timeZone = TZ): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return p;
}

export const METHOD_LABEL = { cash: "현금", transfer: "계좌이체" } as const;

export const STATUS_LABEL = {
  completed: "판매 완료",
  partially_refunded: "부분 환불",
  refunded: "전체 환불",
  cancelled: "취소",
} as const;

/** Parses user-typed amounts like "12,000" or "12000원" into an integer (null if invalid). */
export function parseWon(input: string): number | null {
  const digits = input.replace(/[,\s원₩]/g, "");
  if (!/^\d{1,9}$/.test(digits)) return null;
  return Number(digits);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to legacy path
  }
  // Plain-HTTP LAN pages have no Clipboard API; execCommand still works on most browsers.
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}
