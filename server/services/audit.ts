import type { Db } from "../db/database.ts";
import { nowIso } from "../util.ts";

export interface AuditEntry {
  action: string;
  entity: string;
  entityId?: string | number | null;
  before?: unknown;
  after?: unknown;
  reason?: string;
  deviceId?: string | null;
}

export function writeAudit(db: Db, e: AuditEntry, at = nowIso()): number {
  return db.run(
    `INSERT INTO audit_logs (at, action, entity, entity_id, before_json, after_json, reason, device_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    at,
    e.action,
    e.entity,
    e.entityId == null ? null : String(e.entityId),
    e.before === undefined ? null : JSON.stringify(e.before),
    e.after === undefined ? null : JSON.stringify(e.after),
    e.reason ?? "",
    e.deviceId ?? null,
  ).lastInsertRowid;
}

/** Account numbers are kept in the audit trail but masked to the last 4 digits. */
export function maskAccount(accountNo: string): string {
  if (!accountNo) return "";
  return accountNo.length <= 4 ? "****" : `${"*".repeat(accountNo.length - 4)}${accountNo.slice(-4)}`;
}
