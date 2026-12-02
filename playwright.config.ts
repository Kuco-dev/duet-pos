import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 4877);
const dataDir = path.join(os.tmpdir(), `pos-e2e-${PORT}`);

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "test-results",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    // Use the locally installed Edge so the suite runs without downloading browsers.
    channel: "msedge",
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    trace: "off",
  },
  webServer: {
    command: `node --disable-warning=ExperimentalWarning scripts/e2e-server.ts --port=${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { POS_DATA_DIR: dataDir },
  },
});
