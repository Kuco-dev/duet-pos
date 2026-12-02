import ExcelJS from "exceljs";
import type { Db } from "../db/database.ts";
import type { PaymentMethod, StatsQuery, StatsResult } from "../../shared/types.ts";
import { dateRangeToUtc, zonedParts } from "../util.ts";
import type { StatsService } from "./stats.ts";
import type { SettingsService } from "./settings.ts";
import type { OrderItemRow, OrderRow } from "./orders.ts";
import { displayStatus, netTotalOf } from "./orders.ts";

type Cell = string | number | null;
interface Table {
  title: string;
  columns: { header: string; key: string; money?: boolean; datetime?: boolean; percent?: boolean; width?: number }[];
  rows: Record<string, Cell>[];
}

export const CSV_KINDS = ["orders", "order-items", "products", "variants", "methods", "custom", "discounts", "refunds", "revisions"] as const;
export type CsvKind = (typeof CSV_KINDS)[number];

const METHOD: Record<string, string> = { cash: "현금", transfer: "계좌이체", none: "반환 없음", void: "입력 오류" };
const STATUS: Record<string, string> = {
  completed: "판매 완료",
  partially_refunded: "부분 환불",
  refunded: "전체 환불",
  cancelled: "취소",
};
const REVISION_KIND: Record<string, string> = { original: "최초 판매", edit: "판매 수정", payment_method: "결제수단 정정" };
const SETTLEMENT: Record<string, string> = { none: "-", correction: "입력 오류 정정", actual: "실제 수납·반환", unsettled: "미정산" };

/** Neutralises spreadsheet formula injection for user-entered text (names, memos, reasons). */
export function safeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function csvEscape(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return String(v);
  const s = safeText(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export class ExportService {
  private db: Db;
  private stats: StatsService;
  private settings: SettingsService;

  constructor(db: Db, stats: StatsService, settings: SettingsService) {
    this.db = db;
    this.stats = stats;
    this.settings = settings;
  }

  private localTime(iso: string | null): string {
    if (!iso) return "";
    const p = zonedParts(Date.parse(iso), this.settings.get("booth").timeZone);
    return `${p.date} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}:${String(p.second).padStart(2, "0")}`;
  }

  private ordersInRange(q: StatsQuery): { orders: OrderRow[]; items: OrderItemRow[]; idList: number[] } {
    const range = this.stats.resolveRange(q);
    const { fromIso, toIso } = dateRangeToUtc(range.from ?? undefined, range.to ?? undefined, this.settings.get("booth").timeZone);
    const where: string[] = [];
    const params: string[] = [];
    if (fromIso) {
      where.push("created_at >= ?");
      params.push(fromIso);
    }
    if (toIso) {
      where.push("created_at < ?");
      params.push(toIso);
    }
    const orders = this.db.all<OrderRow>(`SELECT * FROM orders ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id`, ...params);
    const idList = orders.map((o) => o.id);
    const items = idList.length
      ? this.db.all<OrderItemRow>(`SELECT * FROM order_items WHERE order_id IN (${idList.map(() => "?").join(",")}) ORDER BY order_id, line_no`, ...idList)
      : [];
    return { orders, items, idList };
  }

  private inClause(ids: number[]): string {
    return ids.length ? `(${ids.join(",")})` : "(NULL)";
  }

  tables(q: StatsQuery, stats: StatsResult): Record<CsvKind, Table> {
    const { orders, items, idList } = this.ordersInRange(q);
    const orderNo = new Map(orders.map((o) => [o.id, o.order_no]));
    const ids = this.inClause(idList);

    const refunds = this.db.all<{
      id: number;
      order_id: number;
      kind: string;
      amount: number;
      quantity: number;
      reason: string;
      return_method: string;
      created_at: string;
    }>(`SELECT * FROM refunds WHERE order_id IN ${ids} ORDER BY created_at, id`);
    const refundItems = this.db.all<{ refund_id: number; order_item_id: number; quantity: number; amount: number }>(
      `SELECT ri.* FROM refund_items ri JOIN refunds r ON r.id = ri.refund_id WHERE r.order_id IN ${ids} ORDER BY ri.id`,
    );
    const itemById = new Map(items.map((i) => [i.id, i]));
    const revisions = this.db.all<{
      order_id: number;
      revision_no: number;
      kind: string;
      reason: string;
      before_total: number | null;
      after_total: number;
      diff: number;
      settlement: string;
      settlement_method: string | null;
      created_at: string;
    }>(`SELECT * FROM order_revisions WHERE order_id IN ${ids} ORDER BY order_id, revision_no`);
    const audits = this.db.all<{ entity_id: string; at: string; action: string; reason: string }>(
      `SELECT entity_id, at, action, reason FROM audit_logs WHERE entity = 'order' AND action IN ('order.cancel', 'order.payment_record') AND CAST(entity_id AS INTEGER) IN ${ids} ORDER BY at`,
    );

    const money = (header: string, key: string) => ({ header, key, money: true, width: 14 });

    return {
      orders: {
        title: "전체 판매 내역",
        columns: [
          { header: "주문 번호", key: "orderNo", width: 14 },
          { header: "판매 시각", key: "createdAt", datetime: true, width: 20 },
          { header: "상태", key: "status", width: 10 },
          { header: "결제수단", key: "method", width: 10 },
          { header: "상품", key: "items", width: 48 },
          { header: "판매 수량", key: "qty", width: 10 },
          money("할인 전 금액", "subtotal"),
          money("할인 금액", "discount"),
          money("판매 금액", "total"),
          { header: "환불 수량", key: "refundedQty", width: 10 },
          money("환불 금액", "refunded"),
          money("순매출", "net"),
          { header: "수정 횟수", key: "edits", width: 10 },
          { header: "메모", key: "memo", width: 30 },
        ],
        rows: orders.map((o) => ({
          orderNo: o.order_no,
          createdAt: this.localTime(o.created_at),
          status: STATUS[displayStatus(o)],
          method: METHOD[o.payment_method],
          items: items
            .filter((i) => i.order_id === o.id)
            .map((i) => `${i.product_name}${i.variant_name ? `(${i.variant_name})` : ""}×${i.quantity}`)
            .join(", "),
          qty: o.quantity_total,
          subtotal: o.subtotal,
          discount: o.discount_total,
          total: o.total,
          refundedQty: o.refunded_quantity,
          refunded: o.refunded_total,
          net: netTotalOf(o),
          edits: o.revision_no - 1,
          memo: o.memo,
        })),
      },
      "order-items": {
        title: "주문별 상품 상세",
        columns: [
          { header: "주문 번호", key: "orderNo", width: 14 },
          { header: "판매 시각", key: "createdAt", datetime: true, width: 20 },
          { header: "주문 상태", key: "status", width: 10 },
          { header: "상품 번호", key: "code", width: 8 },
          { header: "상품명", key: "name", width: 30 },
          { header: "옵션", key: "variant", width: 16 },
          { header: "기타 메모", key: "memo", width: 20 },
          money("판매 단가", "unitPrice"),
          { header: "수량", key: "qty", width: 8 },
          { header: "단위", key: "unit", width: 8 },
          { header: "구성 수량", key: "pieces", width: 10 },
          money("금액", "gross"),
          money("상품 할인", "itemDiscount"),
          money("전체 할인 배분", "orderShare"),
          money("판매 금액", "net"),
          { header: "환불 수량", key: "refundedQty", width: 10 },
          money("환불 금액", "refunded"),
          money("순매출", "netAfter"),
        ],
        rows: items.map((i) => {
          const o = orders.find((x) => x.id === i.order_id)!;
          const cancelled = o.status === "cancelled";
          return {
            orderNo: o.order_no,
            createdAt: this.localTime(o.created_at),
            status: STATUS[displayStatus(o)],
            code: i.product_code,
            name: i.product_name,
            variant: i.variant_name ?? "",
            memo: i.custom_memo,
            unitPrice: i.unit_price,
            qty: i.quantity,
            unit: i.unit_label,
            pieces: i.quantity * i.pieces_per_unit,
            gross: i.gross,
            itemDiscount: i.item_discount,
            orderShare: i.order_discount_share,
            net: i.net,
            refundedQty: i.refunded_quantity,
            refunded: i.refunded_amount,
            netAfter: cancelled ? 0 : i.net - i.refunded_amount,
          };
        }),
      },
      products: {
        title: "상품별 통계",
        columns: [
          { header: "상품 번호", key: "code", width: 8 },
          { header: "상품명", key: "name", width: 30 },
          { header: "판매 수량", key: "sold", width: 10 },
          { header: "환불 수량", key: "refundedQty", width: 10 },
          { header: "순판매 수량", key: "net", width: 10 },
          { header: "단위", key: "unit", width: 8 },
          { header: "순구성 수량", key: "pieces", width: 10 },
          money("할인 전 금액", "gross"),
          money("할인", "discount"),
          money("환불", "refunded"),
          money("순매출", "sales"),
          { header: "매출 비중", key: "share", percent: true, width: 10 },
        ],
        rows: stats.products.map((p) => ({
          code: p.code,
          name: p.name,
          sold: p.soldQty,
          refundedQty: p.refundedQty,
          net: p.netQty,
          unit: p.unitLabel,
          pieces: p.netPieces,
          gross: p.gross,
          discount: p.discount,
          refunded: p.refunded,
          sales: p.netSales,
          share: p.share,
        })),
      },
      variants: {
        title: "옵션별 통계",
        columns: [
          { header: "상품명", key: "product", width: 30 },
          { header: "옵션", key: "variant", width: 18 },
          { header: "판매 수량", key: "sold", width: 10 },
          { header: "환불 수량", key: "refundedQty", width: 10 },
          { header: "순판매 수량", key: "net", width: 10 },
          money("순매출", "sales"),
          { header: "상품 내 비중", key: "share", percent: true, width: 12 },
        ],
        rows: stats.variants.map((v) => ({
          product: v.productName,
          variant: v.variantName,
          sold: v.soldQty,
          refundedQty: v.refundedQty,
          net: v.netQty,
          sales: v.netSales,
          share: v.shareInProduct,
        })),
      },
      methods: {
        title: "결제수단별 통계",
        columns: [
          { header: "결제수단", key: "method", width: 12 },
          { header: "판매 건수", key: "count", width: 10 },
          money("수납액", "in"),
          money("반환액", "out"),
          money("순수납액", "net"),
        ],
        rows: [
          ...stats.methods.map((m) => ({ method: METHOD[m.method], count: m.orderCount, in: m.inAmount, out: m.outAmount, net: m.netAmount })),
          {
            method: "합계",
            count: stats.methods.reduce((a, m) => a + m.orderCount, 0),
            in: stats.methods.reduce((a, m) => a + m.inAmount, 0),
            out: stats.methods.reduce((a, m) => a + m.outAmount, 0),
            net: stats.reconciliation.ledgerNetTotal,
          },
        ],
      },
      custom: {
        title: "기타 상품 내역",
        columns: [
          { header: "주문 번호", key: "orderNo", width: 14 },
          { header: "판매 시각", key: "createdAt", datetime: true, width: 20 },
          { header: "주문 상태", key: "status", width: 10 },
          { header: "상품명", key: "name", width: 24 },
          { header: "메모", key: "memo", width: 24 },
          money("판매 단가", "unitPrice"),
          { header: "수량", key: "qty", width: 8 },
          money("판매 금액", "net"),
          { header: "환불 수량", key: "refundedQty", width: 10 },
          money("순매출", "netAfter"),
        ],
        rows: items
          .filter((i) => i.is_custom === 1)
          .map((i) => {
            const o = orders.find((x) => x.id === i.order_id)!;
            return {
              orderNo: o.order_no,
              createdAt: this.localTime(o.created_at),
              status: STATUS[displayStatus(o)],
              name: i.product_name,
              memo: i.custom_memo,
              unitPrice: i.unit_price,
              qty: i.quantity,
              net: i.net,
              refundedQty: i.refunded_quantity,
              netAfter: o.status === "cancelled" ? 0 : i.net - i.refunded_amount,
            };
          }),
      },
      discounts: {
        title: "할인 내역",
        columns: [
          { header: "주문 번호", key: "orderNo", width: 14 },
          { header: "판매 시각", key: "createdAt", datetime: true, width: 20 },
          { header: "구분", key: "scope", width: 10 },
          { header: "대상", key: "target", width: 30 },
          { header: "방식", key: "type", width: 10 },
          { header: "할인 값", key: "value", width: 10 },
          money("할인 금액", "amount"),
        ],
        rows: [
          ...orders
            .filter((o) => o.status === "completed" && o.order_discount > 0)
            .map((o) => ({
              orderNo: o.order_no,
              createdAt: this.localTime(o.created_at),
              scope: "주문 전체",
              target: "",
              type: o.order_discount_type === "percent" ? "비율(%)" : "금액",
              value: o.order_discount_value,
              amount: o.order_discount,
            })),
          ...items
            .filter((i) => i.item_discount > 0 && orders.find((o) => o.id === i.order_id)?.status === "completed")
            .map((i) => {
              const o = orders.find((x) => x.id === i.order_id)!;
              return {
                orderNo: o.order_no,
                createdAt: this.localTime(o.created_at),
                scope: "상품",
                target: `${i.product_name}${i.variant_name ? `(${i.variant_name})` : ""}`,
                type: i.discount_type === "percent" ? "비율(%)" : "금액",
                value: i.discount_value,
                amount: i.item_discount,
              };
            }),
        ].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      },
      refunds: {
        title: "환불 내역",
        columns: [
          { header: "주문 번호", key: "orderNo", width: 14 },
          { header: "환불 시각", key: "createdAt", datetime: true, width: 20 },
          { header: "구분", key: "kind", width: 10 },
          { header: "상품", key: "items", width: 40 },
          { header: "환불 수량", key: "qty", width: 10 },
          money("환불 금액", "amount"),
          { header: "반환 방법", key: "method", width: 12 },
          { header: "사유", key: "reason", width: 30 },
        ],
        rows: [
          ...refunds.map((r) => ({
            orderNo: orderNo.get(r.order_id) ?? "",
            createdAt: this.localTime(r.created_at),
            kind: r.kind === "full" ? "전체 환불" : "부분 환불",
            items: refundItems
              .filter((ri) => ri.refund_id === r.id)
              .map((ri) => {
                const it = itemById.get(ri.order_item_id);
                return `${it?.product_name ?? "?"}${it?.variant_name ? `(${it.variant_name})` : ""}×${ri.quantity}`;
              })
              .join(", "),
            qty: r.quantity,
            amount: r.amount,
            method: METHOD[r.return_method],
            reason: r.reason,
          })),
          ...orders
            .filter((o) => o.status === "cancelled")
            .map((o) => ({
              orderNo: o.order_no,
              createdAt: this.localTime(o.cancelled_at),
              kind: "주문 취소",
              items: items
                .filter((i) => i.order_id === o.id)
                .map((i) => `${i.product_name}${i.variant_name ? `(${i.variant_name})` : ""}×${i.quantity}`)
                .join(", "),
              qty: o.quantity_total,
              amount: o.total,
              method: "",
              reason: o.cancel_reason ?? "",
            })),
        ],
      },
      revisions: {
        title: "주문 변경 이력",
        columns: [
          { header: "주문 번호", key: "orderNo", width: 14 },
          { header: "변경 시각", key: "createdAt", datetime: true, width: 20 },
          { header: "차수", key: "rev", width: 6 },
          { header: "유형", key: "kind", width: 14 },
          money("변경 전 금액", "before"),
          money("변경 후 금액", "after"),
          money("차액", "diff"),
          { header: "차액 처리", key: "settlement", width: 14 },
          { header: "처리 수단", key: "method", width: 10 },
          { header: "사유", key: "reason", width: 30 },
        ],
        rows: [
          ...revisions.map((r) => ({
            orderNo: orderNo.get(r.order_id) ?? "",
            createdAt: this.localTime(r.created_at),
            rev: r.revision_no,
            kind: REVISION_KIND[r.kind] ?? r.kind,
            before: r.before_total,
            after: r.after_total,
            diff: r.diff,
            settlement: SETTLEMENT[r.settlement] ?? r.settlement,
            method: r.settlement_method ? METHOD[r.settlement_method as PaymentMethod] : "",
            reason: r.reason,
          })),
          ...audits.map((a) => ({
            orderNo: orderNo.get(Number(a.entity_id)) ?? "",
            createdAt: this.localTime(a.at),
            rev: null,
            kind: a.action === "order.cancel" ? "주문 취소" : "수납 기록 조정",
            before: null,
            after: null,
            diff: null,
            settlement: "",
            method: "",
            reason: a.reason,
          })),
        ].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      },
    };
  }

  csv(kind: CsvKind, q: StatsQuery): string {
    const stats = this.stats.compute(q);
    const table = this.tables(q, stats)[kind];
    const lines = [table.columns.map((c) => csvEscape(c.header)).join(",")];
    for (const row of table.rows) {
      lines.push(
        table.columns
          .map((c) => {
            const v = row[c.key];
            if (c.percent && typeof v === "number") return (Math.round(v * 10000) / 100).toFixed(2);
            return csvEscape(v ?? null);
          })
          .join(","),
      );
    }
    return `\uFEFF${lines.join("\r\n")}\r\n`;
  }

  async xlsx(q: StatsQuery): Promise<Buffer> {
    const stats = this.stats.compute(q);
    const tables = this.tables(q, stats);
    const wb = new ExcelJS.Workbook();
    wb.creator = "Duet POS";
    wb.created = new Date();
    const MONEY = '#,##0"원";-#,##0"원";0"원"';
    const COUNT = "#,##0";
    const headerFill: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
    const headerFont: Partial<ExcelJS.Font> = { bold: true, color: { argb: "FFFFFFFF" } };

    // 1. Summary
    const s = stats.summary;
    const summary = wb.addWorksheet("정산 요약", { views: [{ showGridLines: false }] });
    summary.columns = [{ width: 26 }, { width: 22 }, { width: 4 }, { width: 22 }, { width: 18 }];
    summary.addRow([`${stats.booth.boothName}${stats.booth.eventName ? ` · ${stats.booth.eventName}` : ""} 정산 보고서`]).font = { bold: true, size: 16 };
    summary.addRow([`정산 기간: ${stats.range.label}`]);
    summary.addRow([`생성 시각: ${this.localTime(stats.generatedAt)} (${stats.timeZone})`]);
    summary.addRow([]);
    const kv: [string, number, string][] = [
      ["최종 순매출", s.netSales, MONEY],
      ["할인 전 판매 금액", s.grossSales, MONEY],
      ["총 할인 금액", s.discountTotal, MONEY],
      ["  상품 할인", s.itemDiscountTotal, MONEY],
      ["  주문 전체 할인", s.orderDiscountTotal, MONEY],
      ["총 환불 금액", s.refundTotal, MONEY],
      ["총 판매 건수", s.orderCount, COUNT],
      ["유효 판매 건수", s.validOrderCount, COUNT],
      ["취소 건수", s.cancelledCount, COUNT],
      ["환불 발생 건수", s.refundOrderCount, COUNT],
      ["총 판매 수량", s.quantityTotal, COUNT],
      ["환불 수량", s.refundedQuantity, COUNT],
      ["순판매 수량", s.netQuantity, COUNT],
      ["평균 구매 금액", s.avgOrderValue, MONEY],
    ];
    for (const m of stats.methods) kv.push([`${METHOD[m.method]} 순수납액`, m.netAmount, MONEY]);
    kv.push(["초기 시재금 (매출 제외)", stats.cash.openingFloat, MONEY]);
    kv.push(["장부상 현금 시재", stats.cash.expectedDrawer, MONEY]);
    if (stats.cash.countedCash !== null) {
      kv.push(["현금 실사 금액", stats.cash.countedCash, MONEY]);
      kv.push(["현금 차이", stats.cash.drawerDiff ?? 0, MONEY]);
    }
    for (const [label, value, fmt] of kv) {
      const row = summary.addRow([label, value]);
      row.getCell(2).numFmt = fmt;
      row.getCell(2).alignment = { horizontal: "right" };
      if (label === "최종 순매출") {
        row.font = { bold: true, size: 13 };
        row.getCell(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0F2FE" } };
      }
    }
    summary.addRow([]);
    const rec = stats.reconciliation;
    summary.addRow(["정산 검증"]).font = { bold: true };
    const recRows: [string, number][] = [
      ["주문별 순매출 합계", rec.orderNetTotal],
      ["상품별 순매출 합계", rec.productNetTotal],
      ["결제수단별 순수납 합계", rec.ledgerNetTotal],
    ];
    for (const [label, v] of recRows) {
      const r = summary.addRow([label, v]);
      r.getCell(2).numFmt = MONEY;
    }
    summary.addRow([
      "검증 결과",
      rec.ordersMatchProducts && rec.ledgerMatchesOrders ? "일치" : `차이 있음 (${rec.diffs.length}건, 변경 이력 참고)`,
    ]);
    for (const d of rec.diffs) {
      const r = summary.addRow([`  주문 ${d.orderNo}`, d.diff, "", d.reasons.join(" / ")]);
      r.getCell(2).numFmt = MONEY;
    }
    summary.addRow([]);
    summary.addRow(["판매량 TOP 5", "", "", "매출 TOP 5"]).font = { bold: true };
    for (let i = 0; i < 5; i++) {
      const q1 = stats.topByQuantity[i];
      const q2 = stats.topBySales[i];
      const r = summary.addRow([q1 ? `${i + 1}. ${q1.name}` : "", q1?.netQty ?? null, "", q2 ? `${i + 1}. ${q2.name}` : "", q2?.netSales ?? null]);
      r.getCell(2).numFmt = COUNT;
      r.getCell(5).numFmt = MONEY;
    }

    const order: CsvKind[] = ["orders", "order-items", "products", "variants", "methods", "custom"];
    const addTable = (sheetName: string, t: Table, totals: string[] = []) => {
      const ws = wb.addWorksheet(sheetName, { views: [{ state: "frozen", ySplit: 1 }] });
      ws.columns = t.columns.map((c) => ({ header: c.header, key: c.key, width: c.width ?? 14 }));
      const header = ws.getRow(1);
      header.font = headerFont;
      header.fill = headerFill;
      header.alignment = { vertical: "middle" };
      header.height = 22;
      for (const row of t.rows) {
        const values: Record<string, unknown> = {};
        for (const c of t.columns) {
          const v = row[c.key];
          values[c.key] = typeof v === "string" ? safeText(v) : v;
        }
        ws.addRow(values);
      }
      t.columns.forEach((c, idx) => {
        const col = ws.getColumn(idx + 1);
        if (c.money) col.numFmt = MONEY;
        else if (c.percent) col.numFmt = "0.0%";
        else if (!c.datetime) col.numFmt = COUNT;
      });
      if (totals.length && t.rows.length) {
        const totalRow: Record<string, unknown> = { [t.columns[0].key]: "합계" };
        for (const key of totals) totalRow[key] = t.rows.reduce((a, r) => a + (typeof r[key] === "number" ? (r[key] as number) : 0), 0);
        const r = ws.addRow(totalRow);
        r.font = { bold: true };
        r.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } };
      }
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: t.columns.length } };
      return ws;
    };

    const sheetNames: Record<CsvKind, string> = {
      orders: "전체 판매 내역",
      "order-items": "주문별 상품 상세",
      products: "상품별 통계",
      variants: "옵션별 통계",
      methods: "결제수단별 통계",
      custom: "기타 상품 내역",
      discounts: "할인 내역",
      refunds: "환불 내역",
      revisions: "주문 변경 이력",
    };
    const totals: Partial<Record<CsvKind, string[]>> = {
      orders: ["qty", "subtotal", "discount", "total", "refundedQty", "refunded", "net"],
      "order-items": ["qty", "gross", "itemDiscount", "orderShare", "net", "refundedQty", "refunded", "netAfter"],
      products: ["sold", "refundedQty", "net", "gross", "discount", "refunded", "sales"],
      custom: ["qty", "net", "refundedQty", "netAfter"],
    };
    for (const k of order) addTable(sheetNames[k], tables[k], totals[k]);

    // 8. Discounts + refunds on one sheet
    const dr = wb.addWorksheet("할인 및 환불 내역", { views: [{ state: "frozen", ySplit: 1 }] });
    const drCols = ["구분", "주문 번호", "시각", "대상", "방식/반환", "값/수량", "금액", "사유"];
    dr.columns = drCols.map((h, i) => ({ header: h, width: [10, 14, 20, 40, 12, 10, 14, 30][i] }));
    dr.getRow(1).font = headerFont;
    dr.getRow(1).fill = headerFill;
    for (const r of tables.discounts.rows) {
      dr.addRow([`할인(${r.scope})`, r.orderNo, r.createdAt, safeText(String(r.target ?? "")), r.type, r.value, r.amount, ""]);
    }
    for (const r of tables.refunds.rows) {
      dr.addRow([r.kind, r.orderNo, r.createdAt, safeText(String(r.items ?? "")), r.method, r.qty, r.amount, safeText(String(r.reason ?? ""))]);
    }
    dr.getColumn(7).numFmt = MONEY;
    dr.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: drCols.length } };

    addTable(sheetNames.revisions, tables.revisions);

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf as ArrayBuffer);
  }
}
