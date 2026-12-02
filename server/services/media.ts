import fs from "node:fs";
import path from "node:path";
import sharp, { type Metadata } from "sharp";
import { badRequest, randomToken } from "../util.ts";

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp", "gif", "avif", "heif"]);

export type MediaKind = "products" | "variants" | "branding";

/** Resolves a stored relative media path, refusing anything that escapes the media root. */
export const MEDIA_NAME = /^(products|variants|branding)\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,120}\.(webp|png|jpe?g)$/;

export function resolveMediaPath(mediaDir: string, rel: string): string | null {
  if (!MEDIA_NAME.test(rel) || rel.includes("..")) return null;
  const full = path.resolve(mediaDir, rel);
  return full.startsWith(path.resolve(mediaDir) + path.sep) ? full : null;
}

export function mediaUrl(rel: string | null, version?: string): string | null {
  if (!rel) return null;
  return `/media/${rel}${version ? `?v=${encodeURIComponent(version)}` : ""}`;
}

/**
 * Re-encodes any accepted upload to WebP. Decoding through sharp rejects non-images and strips metadata,
 * so the stored file is never the raw user upload.
 */
export async function storeImage(
  mediaDir: string,
  kind: MediaKind,
  buffer: Buffer,
  opts: { maxSize: number; keepAlpha?: boolean } = { maxSize: 900 },
): Promise<string> {
  if (buffer.length === 0) throw badRequest("빈 파일입니다.");
  if (buffer.length > MAX_UPLOAD_BYTES) throw badRequest("이미지 용량은 8MB 이하여야 합니다.");
  let meta: Metadata;
  try {
    meta = await sharp(buffer, { limitInputPixels: 40_000_000 }).metadata();
  } catch {
    throw badRequest("이미지 파일을 읽을 수 없습니다.");
  }
  if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) {
    throw badRequest("JPG, PNG, WebP, GIF 이미지만 업로드할 수 있습니다.");
  }
  const out = await sharp(buffer, { limitInputPixels: 40_000_000, animated: false })
    .rotate()
    .resize({ width: opts.maxSize, height: opts.maxSize, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 86, alphaQuality: 90 })
    .toBuffer();
  const name = `${kind.slice(0, 1)}-${Date.now().toString(36)}-${randomToken(6)}.webp`;
  const rel = `${kind}/${name}`;
  const full = path.join(mediaDir, kind, name);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, out);
  return rel;
}

/** Deletes a stored file that settings no longer refer to. Best effort: a missing or busy file is not an error. */
export function removeMedia(mediaDir: string, rel: string | null): void {
  const full = rel ? resolveMediaPath(mediaDir, rel) : null;
  if (!full) return;
  try {
    fs.rmSync(full, { force: true });
  } catch {
    // The setting no longer points at the file; a leftover file is not worth failing the request.
  }
}

export function listMediaFiles(mediaDir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(mediaDir)) return out;
  for (const kind of fs.readdirSync(mediaDir, { withFileTypes: true })) {
    if (!kind.isDirectory()) continue;
    for (const f of fs.readdirSync(path.join(mediaDir, kind.name), { withFileTypes: true })) {
      if (f.isFile()) out.push(`${kind.name}/${f.name}`);
    }
  }
  return out;
}
