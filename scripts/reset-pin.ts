import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { type AppEnv, defaultDataDir, parseArgs } from "../server/config.ts";
import { Db } from "../server/db/database.ts";
import { AuthService } from "../server/services/auth.ts";

const args = parseArgs(process.argv.slice(2));
const env = (args.env === "development" || args.env === "test" ? args.env : "production") as AppEnv;
const dataDir = path.resolve(process.env.POS_DATA_DIR ?? defaultDataDir(env));
const dbPath = path.join(dataDir, "pos.sqlite");

if (!fs.existsSync(dbPath)) {
  console.error(`  데이터베이스를 찾을 수 없습니다: ${dbPath}`);
  process.exit(1);
}

console.log("\n  판매자 PIN을 초기화합니다. 판매 기록과 설정은 삭제되지 않습니다.");
console.log("  초기화 후 이 노트북에서 POS를 열면 새 PIN을 설정할 수 있습니다.\n");

if (args.yes !== true) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question("  계속하려면 RESET 을 입력하세요: ");
  rl.close();
  if (answer.trim() !== "RESET") {
    console.log("  취소했습니다.");
    process.exit(0);
  }
}

const db = new Db(dbPath);
AuthService.resetPin(db);
db.close();
console.log("  PIN을 초기화했습니다. 모든 기기에서 로그아웃되었습니다.");
