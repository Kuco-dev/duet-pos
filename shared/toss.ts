export interface TossTransferOptions {
  bank: string;
  accountNo: string;
  amount: number;
  includeAmount?: boolean;
}

export const DEFAULT_BANK_MAP: { label: string; tossBank: string }[] = [
  { label: "카카오뱅크", tossBank: "카카오" },
  { label: "신한은행", tossBank: "신한" },
  { label: "KB국민은행", tossBank: "국민" },
  { label: "우리은행", tossBank: "우리" },
  { label: "하나은행", tossBank: "하나" },
  { label: "IBK기업은행", tossBank: "기업" },
  { label: "토스뱅크", tossBank: "토스뱅크" },
  { label: "NH농협은행", tossBank: "농협" },
  { label: "케이뱅크", tossBank: "케이뱅크" },
];

export function normalizeAccountNo(accountNo: string): string {
  return accountNo.replace(/[\s-]/g, "");
}

export function isValidAccountNo(accountNo: string): boolean {
  return /^[0-9]{6,20}$/.test(normalizeAccountNo(accountNo));
}

/** Reads bank and account from a Toss transfer QR (e.g. one saved from the Toss app). */
export function parseTossTransferLink(text: string): { tossBank: string; accountNo: string } | null {
  const link = text.trim();
  if (!/^supertoss:\/\/send\?/i.test(link)) return null;
  const params = new URLSearchParams(link.slice(link.indexOf("?") + 1));
  const tossBank = params.get("bank")?.trim() ?? "";
  const accountNo = normalizeAccountNo(params.get("accountNo") ?? "");
  if (!tossBank || !isValidAccountNo(accountNo)) return null;
  return { tossBank, accountNo };
}

export const KAKAOPAY_QR_PREFIX = "https://qr.kakaopay.com/";

/**
 * Builds the user-verified Toss transfer deep link. Parameter order matches the verified format:
 * supertoss://send?bank=…&accountNo=…&amount=…&origin=qr
 */
export function createTossTransferLink({ bank, accountNo, amount, includeAmount = true }: TossTransferOptions): string {
  const normalizedBank = bank.trim();
  const normalizedAccount = normalizeAccountNo(accountNo);

  if (!normalizedBank) {
    throw new Error("은행명을 입력해야 합니다.");
  }
  if (!isValidAccountNo(normalizedAccount)) {
    throw new Error("유효한 계좌번호를 입력해야 합니다.");
  }
  if (includeAmount && (!Number.isSafeInteger(amount) || amount <= 0)) {
    throw new Error("유효한 송금 금액이 필요합니다.");
  }

  const params = new URLSearchParams();
  params.set("bank", normalizedBank);
  params.set("accountNo", normalizedAccount);
  if (includeAmount) {
    params.set("amount", String(amount));
  }
  params.set("origin", "qr");
  return `supertoss://send?${params.toString()}`;
}
