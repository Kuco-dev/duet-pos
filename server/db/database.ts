import { DatabaseSync, type StatementSync, type SQLInputValue } from "node:sqlite";

export type Row = Record<string, SQLInputValue>;
export type Params = SQLInputValue[] | Record<string, SQLInputValue>;

/**
 * Thin wrapper over node:sqlite with a statement cache and nestable transactions.
 * synchronous=FULL in WAL mode: every committed sale survives power loss; at booth volumes the cost is negligible.
 */
export class Db {
  readonly raw: DatabaseSync;
  readonly path: string;
  private cache = new Map<string, StatementSync>();
  private depth = 0;
  /** Bumped on every committed write transaction; used by auto-backup to skip idle periods. */
  writeCounter = 0;

  constructor(path: string) {
    this.path = path;
    this.raw = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    this.raw.exec("PRAGMA journal_mode = WAL");
    this.raw.exec("PRAGMA synchronous = FULL");
    this.raw.exec("PRAGMA busy_timeout = 5000");
    this.raw.exec("PRAGMA foreign_keys = ON");
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.stmt(sql).all(...params) as T[];
  }

  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.stmt(sql).get(...params) as T | undefined;
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
    const r = this.stmt(sql).run(...params);
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      const name = `sp${this.depth}`;
      this.depth++;
      this.raw.exec(`SAVEPOINT ${name}`);
      try {
        const r = fn();
        this.raw.exec(`RELEASE ${name}`);
        return r;
      } catch (e) {
        this.raw.exec(`ROLLBACK TO ${name}`);
        this.raw.exec(`RELEASE ${name}`);
        throw e;
      } finally {
        this.depth--;
      }
    }
    this.depth++;
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.raw.exec("COMMIT");
      this.writeCounter++;
      return r;
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    } finally {
      this.depth--;
    }
  }

  clearCache(): void {
    this.cache.clear();
  }

  close(): void {
    this.cache.clear();
    try {
      this.raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      // closing anyway
    }
    this.raw.close();
  }
}

export const bool = (v: boolean | undefined | null): number => (v ? 1 : 0);
