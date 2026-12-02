import { describe, expect, it } from "vitest";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { createTossTransferLink, normalizeAccountNo, parseTossTransferLink } from "../../shared/toss.ts";

// Non-transferable test account number (not a real account).
const TEST_ACCOUNT = "0000-12-3456789";

function decode(link: string): Promise<string | null> {
  return QRCode.toBuffer(link, { errorCorrectionLevel: "M", margin: 4, scale: 8 }).then((buf) => {
    const png = PNG.sync.read(buf);
    return jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data ?? null;
  });
}

describe("parseTossTransferLink", () => {
  it("reads bank and account (keeping leading zeros) from a Toss app QR", () => {
    const link = `supertoss://send?amount=0&bank=${encodeURIComponent("토스뱅크")}&accountNo=000012345678&origin=qr`;
    expect(parseTossTransferLink(link)).toEqual({ tossBank: "토스뱅크", accountNo: "000012345678" });
  });

  it("tolerates surrounding whitespace from QR decoders", () => {
    const link = `  supertoss://send?bank=${encodeURIComponent("신한")}&accountNo=110-123-456789\n`;
    expect(parseTossTransferLink(link)).toEqual({ tossBank: "신한", accountNo: "110123456789" });
  });

  it("rejects other links and invalid accounts", () => {
    expect(parseTossTransferLink("https://qr.kakaopay.com/abc")).toBeNull();
    expect(parseTossTransferLink("supertoss://send?bank=x&accountNo=12")).toBeNull();
    expect(parseTossTransferLink("supertoss://send?accountNo=000012345678")).toBeNull();
  });
});

describe("createTossTransferLink", () => {
  it("matches the user-verified structure with amount enabled by default", () => {
    const link = createTossTransferLink({ bank: "카카오", accountNo: TEST_ACCOUNT, amount: 32_000 });
    const url = new URL(link);
    expect(url.protocol).toBe("supertoss:");
    expect(link.startsWith("supertoss://send?")).toBe(true);
    expect([...url.searchParams.keys()]).toEqual(["bank", "accountNo", "amount", "origin"]);
    expect(url.searchParams.get("bank")).toBe("카카오");
    expect(url.searchParams.get("accountNo")).toBe("0000123456789");
    expect(url.searchParams.get("amount")).toBe("32000");
    expect(url.searchParams.get("origin")).toBe("qr");
  });

  it("percent-encodes the Korean bank name", () => {
    const link = createTossTransferLink({ bank: "신한", accountNo: "110123456789", amount: 50_000 });
    expect(link).toBe("supertoss://send?bank=%EC%8B%A0%ED%95%9C&accountNo=110123456789&amount=50000&origin=qr");
  });

  it("strips hyphens and spaces but keeps leading zeros", () => {
    expect(normalizeAccountNo(" 012-345 678-90 ")).toBe("01234567890");
    const link = createTossTransferLink({ bank: "국민", accountNo: "012-345 678-90", amount: 1_000 });
    expect(new URL(link).searchParams.get("accountNo")).toBe("01234567890");
  });

  it("omits amount when includeAmount is off", () => {
    const link = createTossTransferLink({ bank: "카카오", accountNo: TEST_ACCOUNT, amount: 0, includeAmount: false });
    expect(new URL(link).searchParams.has("amount")).toBe(false);
    expect(link.endsWith("&origin=qr")).toBe(true);
  });

  it("refuses invalid input instead of producing a broken QR", () => {
    expect(() => createTossTransferLink({ bank: "", accountNo: TEST_ACCOUNT, amount: 1_000 })).toThrow();
    expect(() => createTossTransferLink({ bank: "카카오", accountNo: "12a45", amount: 1_000 })).toThrow();
    expect(() => createTossTransferLink({ bank: "카카오", accountNo: TEST_ACCOUNT, amount: 0 })).toThrow();
    expect(() => createTossTransferLink({ bank: "카카오", accountNo: TEST_ACCOUNT, amount: 1_000.5 })).toThrow();
  });

  it("scenario H: generated QR decodes to exactly the deep link at each amount", async () => {
    for (const amount of [32_000, 50_000, 45_000]) {
      const link = createTossTransferLink({ bank: "카카오", accountNo: TEST_ACCOUNT, amount });
      expect(await decode(link)).toBe(link);
      expect(new URL(link).searchParams.get("amount")).toBe(String(amount));
    }
  });
});
