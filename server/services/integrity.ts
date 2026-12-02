import type { Db } from "../db/database.ts";
import type { IntegrityReport } from "../../shared/types.ts";
import { nowIso } from "../util.ts";

/**
 * Structural SQLite checks plus business invariants that the schema cannot express
 * (order header totals must equal the sum of their lines, refunds must match their items, …).
 */
export function checkIntegrity(db: Db, schema = "main"): IntegrityReport {
  const s = schema;
  const sqlite = db.all<{ integrity_check: string }>(`PRAGMA ${s}.integrity_check`).map((r) => r.integrity_check);
  const foreignKeys = db.all(`PRAGMA ${s}.foreign_key_check`).length;
  const invariants: string[] = [];

  const headerMismatch = db.all<{ order_no: string }>(`
    SELECT o.order_no FROM ${s}.orders o
    LEFT JOIN (
      SELECT order_id, SUM(gross) g, SUM(net) n, SUM(item_discount) d, SUM(order_discount_share) od, SUM(quantity) q,
             SUM(refunded_amount) ra, SUM(refunded_quantity) rq, COUNT(*) c
      FROM ${s}.order_items GROUP BY order_id
    ) i ON i.order_id = o.id
    WHERE i.c IS NULL OR o.subtotal <> i.g OR o.total <> i.n OR o.item_discount_total <> i.d OR o.order_discount <> i.od
       OR o.quantity_total <> i.q OR o.refunded_total <> i.ra OR o.refunded_quantity <> i.rq`);
  for (const r of headerMismatch) invariants.push(`주문 ${r.order_no}: 주문 합계와 상품별 합계가 일치하지 않습니다.`);

  const refundMismatch = db.all<{ id: number }>(`
    SELECT r.id FROM ${s}.refunds r
    LEFT JOIN (SELECT refund_id, SUM(amount) a, SUM(quantity) q FROM ${s}.refund_items GROUP BY refund_id) ri ON ri.refund_id = r.id
    WHERE ri.a IS NULL OR r.amount <> ri.a OR r.quantity <> ri.q`);
  for (const r of refundMismatch) invariants.push(`환불 #${r.id}: 환불 합계와 환불 항목 합계가 일치하지 않습니다.`);

  const itemRefundMismatch = db.all<{ id: number }>(`
    SELECT i.id FROM ${s}.order_items i
    LEFT JOIN (SELECT order_item_id, SUM(quantity) q, SUM(amount) a FROM ${s}.refund_items GROUP BY order_item_id) ri ON ri.order_item_id = i.id
    WHERE i.refunded_quantity <> COALESCE(ri.q, 0) OR i.refunded_amount <> COALESCE(ri.a, 0)`);
  for (const r of itemRefundMismatch) invariants.push(`주문 항목 #${r.id}: 환불 수량·금액 기록이 일치하지 않습니다.`);

  const missingOriginal = db.all<{ order_no: string }>(`
    SELECT o.order_no FROM ${s}.orders o
    WHERE NOT EXISTS (SELECT 1 FROM ${s}.order_revisions r WHERE r.order_id = o.id AND r.revision_no = 1)`);
  for (const r of missingOriginal) invariants.push(`주문 ${r.order_no}: 최초 판매 기록이 없습니다.`);

  const activeCarts = db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${s}.carts WHERE status = 'active'`)?.c ?? 0;
  if (activeCarts > 1) invariants.push("활성 장바구니가 2개 이상입니다.");

  return {
    ok: sqlite.length === 1 && sqlite[0] === "ok" && foreignKeys === 0 && invariants.length === 0,
    sqlite,
    foreignKeys,
    invariants,
    checkedAt: nowIso(),
  };
}
