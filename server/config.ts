import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type AppEnv = "production" | "development" | "test";

export interface AppConfig {
  env: AppEnv;
  rootDir: string;
  distDir: string;
  dataDir: string;
  dbPath: string;
  mediaDir: string;
  backupDir: string;
  port: number;
  /** Bind address; overridden to 127.0.0.1 when LAN mode is disabled. */
  host: string;
  open: boolean;
  /** Skip the interactive IP prompt (tests, CI). */
  interactive: boolean;
}

export const DEFAULT_PORT = 4848;
export const APP_ID = "duet-pos";

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const arg of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (m) out[m[1]] = m[2] ?? true;
  }
  return out;
}

export function defaultDataDir(env: AppEnv): string {
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "share");
  return path.join(base, "DuetPOS", env);
}

export function createConfig(overrides: Partial<AppConfig> & { env: AppEnv }): AppConfig {
  const dataDir = path.resolve(overrides.dataDir ?? process.env.POS_DATA_DIR ?? defaultDataDir(overrides.env));
  const config: AppConfig = {
    rootDir,
    distDir: path.join(rootDir, "dist"),
    dataDir,
    dbPath: path.join(dataDir, "pos.sqlite"),
    mediaDir: path.join(dataDir, "media"),
    backupDir: path.join(dataDir, "backups"),
    port: DEFAULT_PORT,
    host: "0.0.0.0",
    open: false,
    interactive: false,
    ...overrides,
  };
  for (const dir of [config.dataDir, config.mediaDir, config.backupDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return config;
}
