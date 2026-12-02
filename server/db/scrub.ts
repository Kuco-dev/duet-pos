import { DatabaseSync } from "node:sqlite";

/** Tables that hold the PIN hash and login sessions. A copy of the database must never carry them. */
const CREDENTIAL_TABLES = ["auth_secrets", "auth_sessions", "display_sessions"];

// Backups made by an older schema may lack some of these tables.
function presentTables(db: DatabaseSync): string[] {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  return CREDENTIAL_TABLES.filter((t) => exists.get(t) !== undefined);
}

/** True when a database file still holds a PIN hash or session rows. */
export function hasCredentials(file: string): boolean {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return presentTables(db).some((t) => db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get() !== undefined);
  } finally {
    db.close();
  }
}

/**
 * Removes the PIN hash and every session from a database copy, then rewrites the file so the deleted rows
 * cannot be read back from free pages. Returns the result of the integrity check that follows ("ok" when sound).
 */
export function stripCredentials(file: string): string {
  const db = new DatabaseSync(file);
  try {
    // A backup copy inherits WAL mode; switching back keeps it a single self-contained file.
    db.exec("PRAGMA journal_mode = DELETE");
    for (const t of presentTables(db)) db.exec(`DELETE FROM ${t}`);
    db.exec("VACUUM");
    return (db.prepare("PRAGMA quick_check").get() as { quick_check: string }).quick_check;
  } finally {
    db.close();
  }
}
