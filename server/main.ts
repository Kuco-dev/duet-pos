import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { spawn } from "node:child_process";
import QRCode from "qrcode";
import { createApp } from "./app.ts";
import { type AppEnv, DEFAULT_PORT, createConfig, parseArgs } from "./config.ts";
import { listLanAddresses } from "./services/network.ts";
import { randomToken } from "./util.ts";

process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (w.name !== "ExperimentalWarning") console.warn(w);
});

const args = parseArgs(process.argv.slice(2));
const env = (args.env === "development" || args.env === "test" ? args.env : "production") as AppEnv;
const requestedPort = Number(args.port ?? process.env.POS_PORT ?? DEFAULT_PORT);

async function choosePort(start: number): Promise<number> {
  const net = await import("node:net");
  for (let port = start; port < start + 20; port++) {
    const free = await new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.once("error", () => resolve(false));
      srv.listen(port, "0.0.0.0", () => srv.close(() => resolve(true)));
    });
    if (free) return port;
    console.log(`  ! 포트 ${port}이(가) 이미 사용 중입니다. (다른 POS 창이 열려 있거나 다른 프로그램이 사용 중일 수 있습니다)`);
  }
  throw new Error(`${start}~${start + 19} 포트를 모두 사용할 수 없습니다. --port=다른번호 로 실행하세요.`);
}

async function chooseAddress(interactive: boolean): Promise<string | null> {
  const list = listLanAddresses();
  if (list.length === 0) return null;
  if (!interactive || list.length === 1 || !process.stdin.isTTY) return list[0].address;
  console.log("\n  이 노트북의 네트워크 주소가 여러 개입니다. 태블릿과 같은 Wi-Fi/핫스팟의 주소를 고르세요.");
  list.forEach((a, i) => console.log(`   ${i + 1}) ${a.address.padEnd(16)} ${a.name}${a.recommended ? "  (추천)" : ""}`));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const timer = setTimeout(() => rl.close(), 20_000);
  try {
    const answer = await rl.question(`  번호 입력 [Enter=1, 20초 후 자동 선택]: `);
    const idx = Number(answer.trim() || "1") - 1;
    return list[idx]?.address ?? list[0].address;
  } catch {
    return list[0].address;
  } finally {
    clearTimeout(timer);
    rl.close();
  }
}

async function main() {
  const config = createConfig({ env, open: args.open === true, interactive: args["no-prompt"] !== true });
  const port = await choosePort(requestedPort);
  const runtimeToken = randomToken();
  const { app, ctx } = await createApp({ ...config, port }, { logger: env === "development", runtimeToken });

  const lan = ctx.settings.get("security").lanEnabled;
  const host = lan ? "0.0.0.0" : "127.0.0.1";
  ctx.network.port = port;
  ctx.network.boundHost = host;
  await app.listen({ port, host });

  const runtimeFile = path.join(config.dataDir, "runtime.json");
  fs.writeFileSync(runtimeFile, JSON.stringify({ pid: process.pid, port, token: runtimeToken, startedAt: new Date().toISOString() }));
  const cleanup = () => fs.rmSync(runtimeFile, { force: true });
  process.on("exit", cleanup);
  for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) {
    process.on(sig, () => {
      void app.close().finally(() => process.exit(0));
    });
  }

  const ip = lan ? await chooseAddress(config.interactive) : null;
  ctx.network.selected = ip;
  ctx.backup.startAuto(() => ctx.settings.get("backup").autoBackupMinutes, () => ctx.settings.get("backup").keepCount);

  const posUrl = `http://localhost:${port}/pos`;
  const displayUrl = ip ? `http://${ip}:${port}/display` : null;
  console.log("\n  ──────────────────────────────────────────────");
  console.log(`   Duet POS 실행 중  (${env})`);
  console.log("  ──────────────────────────────────────────────");
  console.log(`   판매자 POS (이 노트북) : ${posUrl}`);
  if (ip) console.log(`   판매자 POS (스마트폰)  : http://${ip}:${port}/pos`);
  if (displayUrl) {
    console.log(`   구매자 디스플레이      : ${displayUrl}`);
    console.log("\n   태블릿 카메라로 아래 QR을 스캔하면 구매자 디스플레이 주소가 열립니다.");
    console.log("   (처음 연결할 때는 판매자 화면 > 설정 > 구매자 디스플레이의 '연결 QR'을 사용하세요)\n");
    console.log(await QRCode.toString(displayUrl, { type: "terminal", small: true, errorCorrectionLevel: "M" }));
  } else {
    console.log("   LAN 접속이 꺼져 있어 이 노트북에서만 접속할 수 있습니다.");
  }
  console.log(`   데이터 폴더 : ${config.dataDir}`);
  console.log("   종료하려면 이 창에서 Ctrl+C 를 누르거나 stop.bat 을 실행하세요.\n");

  if (config.open) {
    spawn("cmd", ["/c", "start", "", posUrl], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  }
}

main().catch((e) => {
  console.error(`\n  [오류] POS 서버를 시작하지 못했습니다: ${(e as Error).message}\n`);
  process.exit(1);
});
