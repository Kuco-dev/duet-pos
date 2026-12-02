import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import jsQR from "jsqr";
import { KAKAOPAY_QR_PREFIX, parseTossTransferLink } from "../../shared/toss.ts";
import { badRequest, randomToken } from "../util.ts";
import { MAX_UPLOAD_BYTES } from "./media.ts";

export type DecodedPaymentQr =
  | { kind: "kakaopay"; link: string }
  | { kind: "toss"; tossBank: string; accountNo: string };

/** Decodes a QR from an image; tries the full image and a grayscale, upscaled copy for small codes. */
export async function decodeQrImage(buffer: Buffer): Promise<string | null> {
  if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) return null;
  // Small first (fast for typical app screenshots), larger only if that fails.
  const attempts = [
    () => sharp(buffer, { limitInputPixels: 40_000_000 }).rotate().resize({ width: 800, height: 800, fit: "inside", withoutEnlargement: true }),
    () => sharp(buffer, { limitInputPixels: 40_000_000 }).rotate().grayscale().normalise().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }),
  ];
  for (const make of attempts) {
    try {
      const { data, info } = await make().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const code = jsQR(new Uint8ClampedArray(data), info.width, info.height);
      if (code?.data) return code.data;
    } catch {
      return null;
    }
  }
  return null;
}

export function classifyPaymentQr(text: string | null): DecodedPaymentQr | null {
  if (!text) return null;
  if (text.startsWith(KAKAOPAY_QR_PREFIX) && /^https:\/\/qr\.kakaopay\.com\/[A-Za-z0-9]+$/.test(text)) {
    return { kind: "kakaopay", link: text };
  }
  const toss = parseTossTransferLink(text);
  return toss ? { kind: "toss", ...toss } : null;
}

/** Stores a scannable copy of the QR (white background, lossless, at most 1400px) as WebP under branding/. */
export async function storePaymentQrImage(mediaDir: string, buffer: Buffer): Promise<string> {
  const out = await sharp(buffer, { limitInputPixels: 40_000_000 })
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize({ width: 1400, height: 1400, fit: "inside", withoutEnlargement: true })
    .webp({ lossless: true })
    .toBuffer();
  const rel = `branding/kakaopay-${Date.now().toString(36)}-${randomToken(6)}.webp`;
  const full = path.join(mediaDir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, out);
  return rel;
}

export async function readPaymentQr(buffer: Buffer): Promise<DecodedPaymentQr> {
  const decoded = classifyPaymentQr(await decodeQrImage(buffer));
  if (!decoded) {
    throw badRequest("QR을 읽을 수 없습니다. 카카오페이 송금 QR 또는 토스 송금 QR 이미지를 올려 주세요.");
  }
  return decoded;
}
