import fs from "node:fs";
import path from "node:path";
import { type AppEnv, defaultDataDir, parseArgs } from "../server/config.ts";

const args = parseArgs(process.argv.slice(2));
const env = (args.env === "development" || args.env === "test" ? args.env : "production") as AppEnv;
const dataDir = path.resolve(process.env.POS_DATA_DIR ?? defaultDataDir(env));
const runtimeFile = path.join(dataDir, "runtime.json");

if (!fs.existsSync(runtimeFile)) {
  console.log("  실행 중인 POS 서버 정보를 찾지 못했습니다. 이미 종료되었을 수 있습니다.");
  process.exit(0);
}

const { port, token, pid } = JSON.parse(fs.readFileSync(runtimeFile, "utf8")) as { port: number; token: string; pid: number };

try {
  const res = await fetch(`http://127.0.0.1:${port}/api/system/shutdown`, {
    method: "POST",
    headers: { "x-runtime-token": token, "content-type": "application/json" },
    body: "{}",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  console.log(`  POS 서버를 안전하게 종료했습니다. (포트 ${port})`);
} catch {
  // Server not answering: fall back to the recorded PID so a hung process does not block the next start.
  try {
    process.kill(pid);
    console.log(`  서버가 응답하지 않아 프로세스(${pid})를 종료했습니다.`);
  } catch {
    console.log("  POS 서버가 이미 종료되어 있습니다.");
  }
  fs.rmSync(runtimeFile, { force: true });
}
