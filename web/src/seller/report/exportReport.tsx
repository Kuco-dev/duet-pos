import { createPortal, flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { toPng } from "html-to-image";
import type { StatsResult } from "@shared/types.ts";
import regularFont from "pretendard/dist/web/static/woff2/Pretendard-Regular.woff2?url";
import semiboldFont from "pretendard/dist/web/static/woff2/Pretendard-SemiBold.woff2?url";
import boldFont from "pretendard/dist/web/static/woff2/Pretendard-Bold.woff2?url";
import { saveBlob } from "../../lib/api.ts";
import { ReportLayout, reportBlocks, type ReportMode, type ReportTheme } from "./ReportLayout.tsx";

const width = 1920;
const maxHeight = 12000;
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** html-to-image awaits requestAnimationFrame per image; rAF never fires in a background tab, so fall back to a timer while exporting. */
function keepFramesInBackground(): () => void {
  const native = window.requestAnimationFrame;
  window.requestAnimationFrame = (callback) => {
    let fired = false;
    const timer = setTimeout(() => {
      fired = true;
      callback(performance.now());
    }, 50);
    return native((time) => {
      if (fired) return;
      clearTimeout(timer);
      callback(time);
    });
  };
  return () => {
    window.requestAnimationFrame = native;
  };
}

function withDeadline<Value>(work: Promise<Value>, message: string, ms = 10_000): Promise<Value> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    void work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function ready(node: HTMLElement, chart: boolean) {
  await withDeadline(Promise.all([400, 600, 700].map((weight) => document.fonts.load(`${weight} 26px Pretendard`, "정산 보고서"))).then(() => document.fonts.ready), "보고서 글꼴을 불러오지 못했습니다.");
  await Promise.all([...node.querySelectorAll("img")].map(async (image) => {
    try { await withDeadline(image.decode(), "로고를 불러오지 못했습니다."); }
    catch { if (image.isConnected) throw new Error("보고서 로고를 불러오지 못했습니다."); }
  }));
  await withDeadline((async () => {
    await frame();
    await frame();
    for (let attempt = 0; chart && attempt < 120; attempt += 1) {
      if (!node.isConnected || node.querySelector("svg.recharts-surface .recharts-cartesian-grid-horizontal line")) return;
      await frame();
    }
    if (chart) throw new Error("보고서 차트를 준비하지 못했습니다.");
  })(), "보고서 차트를 준비하지 못했습니다.");
}

async function logoDataUrl(url: string | null) {
  if (!url) return null;
  try {
    if (new URL(url, location.href).origin !== location.origin) return null;
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const source = await blobDataUrl(await response.blob());
    const image = new Image();
    image.src = source;
    await withDeadline(image.decode(), "로고를 불러오지 못했습니다.");
    return source;
  } catch { return null; }
}

/** Decodes locally: fetch("data:…") is blocked by the app's CSP (connect-src 'self'). */
function dataUrlToBlob(dataUrl: string): Blob {
  const [head, b64] = dataUrl.split(",", 2);
  const mime = /data:([^;]+)/.exec(head)?.[1] ?? "application/octet-stream";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function localFontCss() {
  const faces = [[400, regularFont], [600, semiboldFont], [700, boldFont]] as const;
  return (await Promise.all(faces.map(async ([weight, url]) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("보고서 글꼴을 포함하지 못했습니다.");
    const data = await blobDataUrl(await response.blob());
    return `@font-face{font-family:Pretendard;font-style:normal;font-weight:${weight};src:url("${data}") format("woff2");}`;
  }))).join("\n");
}

function timestamp(iso: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const pick = (key: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === key)?.value ?? "";
  return `${pick("year")}${pick("month")}${pick("day")}-${pick("hour")}${pick("minute")}`;
}

export async function exportReport(data: StatsResult, mode: ReportMode, theme: ReportTheme, setProgress: (message: string) => void) {
  const host = document.createElement("div");
  Object.assign(host.style, { position: "fixed", left: "-100000px", top: "0", width: `${width}px`, pointerEvents: "none" });
  host.setAttribute("aria-hidden", "true");
  host.inert = true;
  const root = createRoot(document.createElement("div"));
  document.body.append(host);
  const restoreFrames = keepFramesInBackground();
  try {
    const blocks = reportBlocks(data, mode);
    const logoUrl = await logoDataUrl(data.booth.logoUrl);
    async function render(selection: typeof blocks, page?: number) {
      flushSync(() => root.render(createPortal(<ReportLayout data={data} mode={mode} theme={theme} blocks={selection} page={page} logoUrl={logoUrl} />, host)));
      const node = host.querySelector<HTMLElement>(".pos-report");
      if (!node) throw new Error("보고서 레이아웃을 준비하지 못했습니다.");
      await ready(node, data.hourly.length > 0 && selection.some((block) => block.key === "hourly-chart"));
      return node;
    }

    const full = await render(blocks);
    const selections: (typeof blocks)[] = [blocks];
    if (full.scrollHeight > maxHeight) {
      const sections = [...full.querySelectorAll<HTMLElement>(".report-block")];
      const heights = sections.map((section) => section.getBoundingClientRect().height);
      const gap = Number.parseFloat(getComputedStyle(full).rowGap);
      const overhead = full.scrollHeight - heights.reduce((total, height) => total + height + gap, 0) + 64;
      selections.length = 0;
      let current: typeof blocks = [];
      let height = overhead;
      for (const [index, block] of blocks.entries()) {
        const size = heights[index] + gap;
        if (current.length && height + size > maxHeight) { selections.push(current); current = []; height = overhead; }
        current.push(block);
        height += size;
      }
      if (current.length) selections.push(current);
    }

    const blobs: Blob[] = [];
    let fontEmbedCSS: string | undefined;
    for (let index = 0; index < selections.length; index += 1) {
      setProgress(`PNG 생성 중 (${index + 1}/${selections.length}쪽)`);
      const node = selections[index] === blocks ? full : await render(selections[index], index + 1);
      if (node.scrollHeight > maxHeight) {
        const selection = selections[index];
        if (selection.length === 1) throw new Error("보고서의 한 섹션이 PNG 최대 높이를 초과했습니다.");
        const middle = Math.ceil(selection.length / 2);
        selections.splice(index, 1, selection.slice(0, middle), selection.slice(middle));
        index -= 1;
        continue;
      }
      const options = { pixelRatio: 1, width, height: node.scrollHeight, backgroundColor: getComputedStyle(node).backgroundColor, cacheBust: true, skipFonts: false };
      // Embed only the three weights the report uses (~2.3MB). Auto-detection would inline all 18 Pretendard files (~17MB) and stall.
      fontEmbedCSS ??= await localFontCss();
      const png = await withDeadline(toPng(node, { ...options, fontEmbedCSS }), "PNG 이미지를 만들지 못했습니다.", 60_000);
      if (!png.startsWith("data:image/png")) throw new Error("PNG 파일을 생성하지 못했습니다.");
      blobs.push(dataUrlToBlob(png));
    }

    const base = `duet-settlement-${mode}-${theme}-${timestamp(data.generatedAt, data.timeZone)}`;
    blobs.forEach((blob, index) => saveBlob(blob, `${base}${blobs.length > 1 ? `-${index + 1}` : ""}.png`));
    return blobs.length;
  } finally {
    restoreFrames();
    root.unmount();
    host.remove();
  }
}