import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { type AppEnv, defaultDataDir, parseArgs } from "../server/config.ts";
import { stripCredentials } from "../server/db/scrub.ts";

const args = parseArgs(process.argv.slice(2));
const env = (args.env === "development" || args.env === "test" ? args.env : "production") as AppEnv;
const dataDir = path.resolve(process.env.POS_DATA_DIR ?? defaultDataDir(env));
const dbPath = path.join(dataDir, "pos.sqlite");
const target = typeof args.to === "string" ? path.resolve(args.to) : path.join(dataDir, "backups");

if (!fs.existsSync(dbPath)) {
  console.error(`  데이터베이스를 찾을 수 없습니다: ${dbPath}`);
  process.exit(1);
}

fs.mkdirSync(target, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const dest = path.join(target, `pos-manual-${stamp}-${Math.random().toString(36).slice(2, 6)}.sqlite`);

// The SQLite online backup API produces a consistent snapshot even while the server is running in WAL mode.
const src = new DatabaseSync(dbPath, { readOnly: true });
try {
  await backup(src, dest);
} finally {
  src.close();
}

// The copy leaves this laptop (USB, cloud), so the PIN hash and login sessions are removed from it first.
if (stripCredentials(dest) !== "ok") {
  fs.rmSync(dest, { force: true });
  console.error("  백업 파일 검증에 실패했습니다.");
  process.exit(1);
}

const check = new DatabaseSync(dest, { readOnly: true });
const result = (check.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
const orders = (check.prepare("SELECT COUNT(*) AS c FROM orders").get() as { c: number }).c;
check.close();

if (result !== "ok") {
  console.error(`  백업 파일 검증에 실패했습니다: ${result}`);
  process.exit(1);
}
console.log(`  백업을 만들었습니다. (주문 ${orders}건)`);
console.log(`  ${dest}`);
