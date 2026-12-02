// Boots a throwaway test-environment server for Playwright: fresh data dir, never the production database.
import fs from "node:fs";
import { createApp } from "../server/app.ts";
import { createConfig, parseArgs } from "../server/config.ts";

const args = parseArgs(process.argv.slice(2));
const port = Number(args.port ?? 4877);
const dataDir = process.env.POS_DATA_DIR;
if (!dataDir || !/pos-e2e/.test(dataDir)) throw new Error("e2e server requires a dedicated POS_DATA_DIR");
fs.rmSync(dataDir, { recursive: true, force: true });

const config = createConfig({ env: "test", dataDir, port, host: "127.0.0.1" });
const { app, ctx } = await createApp(config);
ctx.network.port = port;
await app.listen({ port, host: "127.0.0.1" });
console.log(`e2e server on ${port} (${dataDir})`);
