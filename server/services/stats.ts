import type { Db } from "../db/database.ts";
import type {
  CustomItemStat,
  MethodStat,
  PaymentMethod,
  ProductStat,
  ReconciliationDiff,
  StatsQuery,
  StatsResult,
  TimeBucket,
  VariantStat,
} from "../../shared/types.ts";
import { addDays, badRequest, dateRangeToUtc, isDateString, nowIso, zonedParts } from "../util.ts";
import type { SettingsService } from "./settings.ts";
import type { OrderItemRow, OrderRow } from "./orders.ts";
import { netTotalOf } from "./orders.ts";
import { mediaUrl } from "./media.ts";

interface PaymentRow {
  order_id: number;
  direction: "in" | "out";
  method: PaymentMethod;
  amount: number;
}

const METHODS: PaymentMethod[] = ["cash", "transfer"];

/**
 * Single aggregation path for the dashboard, settlement screen, PNG, CSV and Excel.
 * Basis: everything is attributed to the order's sale time (revisions/refunds/receipts included),
 * so a period's order, product and ledger totals reconcile with each other.
 */
export class StatsService {
  private db: Db;
  private settings: SettingsService;

  constructor(db: Db, settings: SettingsService) {
    this.db = db;
    this.settings = settings;
  }

  resolveRange(q: StatsQuery): { label: string; from: string | null; to: string | null } {
    const tz = this.settings.get("booth").timeZone;
    const today = zonedParts(Date.now(), tz).date;
    switch (q.range) {
      case "today":
        return { label: `오늘 (${today})`, from: today, to: today };
      case "yesterday": {
        const y = addDays(today, -1);
        return { label: `어제 (${y})`, from: y, to: y };
      }
      case "custom": {
        if ((q.from && !isDateString(q.from)) || (q.to && !isDateString(q.to))) throw badRequest("날짜 형식이 올바르지 않습니다.");
        if (q.from && q.to && q.from > q.to) throw badRequest("시작일이 종료일보다 늦습니다.");
        const label = `${q.from ?? "처음"} ~ ${q.to ?? "현재"}`;
        return { label, from: q.from ?? null, to: q.to ?? null };
      }
      default:
        return { label: "전체 기간", from: null, to: null };
    }
  }

  compute(q: StatsQuery): StatsResult {
    const booth = this.settings.get("booth");
    const tz = booth.timeZone;
    const range = this.resolveRange(q);
    const { fromIso, toIso } = dateRangeToUtc(range.from ?? undefined, range.to ?? undefined, tz);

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
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const orders = this.db.all<OrderRow>(`SELECT * FROM orders ${whereSql} ORDER BY created_at`, ...params);
    const orderIds = new Set(orders.map((o) => o.id));
    const completed = orders.filter((o) => o.status === "completed");
    const completedIds = new Set(completed.map((o) => o.id));

    const allItems = orderIds.size
      ? this.db.all<OrderItemRow>(`SELECT i.* FROM order_items i JOIN orders o ON o.id = i.order_id ${whereSql.replaceAll("created_at", "o.created_at")}`, ...params)
      : [];
    const items = allItems.filter((i) => completedIds.has(i.order_id));
    const payments = orderIds.size
      ? this.db
          .all<PaymentRow>(
            `SELECT p.order_id, p.direction, p.method, p.amount FROM payments p JOIN orders o ON o.id = p.order_id
             ${whereSql.replaceAll("created_at", "o.created_at")} ${where.length ? "AND" : "WHERE"} p.voided_at IS NULL`,
            ...params,
          )
      : [];

    // ── Summary
    const sum = (arr: number[]) => arr.reduce((a, b) => a + b, 0);
    const grossSales = sum(completed.map((o) => o.subtotal));
    const itemDiscountTotal = sum(completed.map((o) => o.item_discount_total));
    const orderDiscountTotal = sum(completed.map((o) => o.order_discount));
    const salesAfterDiscount = sum(completed.map((o) => o.total));
    const refundTotal = sum(completed.map((o) => o.refunded_total));
    const netSales = salesAfterDiscount - refundTotal;
    const quantityTotal = sum(completed.map((o) => o.quantity_total));
    const refundedQuantity = sum(completed.map((o) => o.refunded_quantity));
    const validOrders = completed.filter((o) => o.refunded_quantity < o.quantity_total);
    const netPieces = sum(items.map((i) => (i.quantity - i.refunded_quantity) * i.pieces_per_unit));

    // ── Products
    const productRows = this.db.all<{
      id: number;
      code: string;
      name: string;
      unit_label: string;
      piece_label: string;
      is_custom: number;
      active: number;
      sort_order: number;
    }>("SELECT id, code, name, unit_label, piece_label, is_custom, active, sort_order FROM products ORDER BY sort_order, id");
    const productInfo = new Map(productRows.map((p) => [p.id, p]));

    const emptyStat = (p: { id: number | null; code: string | null; name: string; isCustom: boolean; active: boolean; unitLabel: string; pieceLabel: string }): ProductStat => ({
      productId: p.id,
      code: p.code,
      name: p.name,
      isCustom: p.isCustom,
      active: p.active,
      unitLabel: p.unitLabel,
      soldQty: 0,
      refundedQty: 0,
      netQty: 0,
      netPieces: 0,
      pieceLabel: p.pieceLabel,
      gross: 0,
      discount: 0,
      refunded: 0,
      netSales: 0,
      share: 0,
    });

    const productStats = new Map<string, ProductStat>();
    for (const p of productRows) {
      productStats.set(p.is_custom ? "custom" : `p${p.id}`, emptyStat({
        id: p.id,
        code: p.code,
        name: p.name,
        isCustom: p.is_custom === 1,
        active: p.active === 1,
        unitLabel: p.unit_label,
        pieceLabel: p.piece_label,
      }));
    }
    const customItems = new Map<string, CustomItemStat>();
    const variantStats = new Map<string, VariantStat>();
    const variantRows = this.db.all<{ id: number; product_id: number; name: string; active: number; sort_order: number }>(
      "SELECT id, product_id, name, active, sort_order FROM product_variants ORDER BY product_id, sort_order, id",
    );
    const productsWithVariants = new Set(variantRows.map((v) => v.product_id));
    for (const v of variantRows) {
      const p = productInfo.get(v.product_id);
      if (!p || !p.active || !v.active) continue;
      variantStats.set(`${v.product_id}:${v.id}`, {
        productId: v.product_id,
        productName: p.name,
        variantId: v.id,
        variantName: v.name,
        soldQty: 0,
        refundedQty: 0,
        netQty: 0,
        netSales: 0,
        shareInProduct: 0,
      });
    }
    const variantNames = new Map(variantRows.map((v) => [v.id, v.name]));

    for (const i of items) {
      const netQty = i.quantity - i.refunded_quantity;
      const lineNet = i.net - i.refunded_amount;
      const key = i.is_custom ? "custom" : i.product_id !== null && productInfo.has(i.product_id) ? `p${i.product_id}` : `n:${i.product_name}`;
      let stat = productStats.get(key);
      if (!stat) {
        stat = emptyStat({
          id: i.product_id,
          code: i.product_code,
          name: i.is_custom ? "기타" : i.product_name,
          isCustom: i.is_custom === 1,
          active: false,
          unitLabel: i.unit_label,
          pieceLabel: i.piece_label,
        });
        productStats.set(key, stat);
      }
      stat.soldQty += i.quantity;
      stat.refundedQty += i.refunded_quantity;
      stat.netQty += netQty;
      stat.netPieces += netQty * i.pieces_per_unit;
      stat.gross += i.gross;
      stat.discount += i.item_discount + i.order_discount_share;
      stat.refunded += i.refunded_amount;
      stat.netSales += lineNet;

      if (i.is_custom) {
        const c = customItems.get(i.product_name) ?? { name: i.product_name, soldQty: 0, refundedQty: 0, netQty: 0, netSales: 0 };
        c.soldQty += i.quantity;
        c.refundedQty += i.refunded_quantity;
        c.netQty += netQty;
        c.netSales += lineNet;
        customItems.set(i.product_name, c);
        continue;
      }
      if (i.variant_id !== null || (i.product_id !== null && productsWithVariants.has(i.product_id))) {
        const vKey = `${i.product_id}:${i.variant_id ?? "none"}`;
        let v = variantStats.get(vKey);
        if (!v) {
          v = {
            productId: i.product_id,
            productName: (i.product_id !== null && productInfo.get(i.product_id)?.name) || i.product_name,
            variantId: i.variant_id,
            variantName: i.variant_id === null ? "옵션 미지정" : (variantNames.get(i.variant_id) ?? i.variant_name ?? "옵션"),
            soldQty: 0,
            refundedQty: 0,
            netQty: 0,
            netSales: 0,
            shareInProduct: 0,
          };
          variantStats.set(vKey, v);
        }
        v.soldQty += i.quantity;
        v.refundedQty += i.refunded_quantity;
        v.netQty += netQty;
        v.netSales += lineNet;
      }
    }

    const products = [...productStats.values()].filter((p) => p.active || p.soldQty > 0 || p.isCustom);
    for (const p of products) p.share = netSales > 0 ? p.netSales / netSales : 0;
    const productNetTotal = sum(products.map((p) => p.netSales));

    const variants = [...variantStats.values()];
    const productNetQty = new Map<number | null, number>();
    for (const v of variants) productNetQty.set(v.productId, (productNetQty.get(v.productId) ?? 0) + v.netQty);
    for (const v of variants) {
      const total = productNetQty.get(v.productId) ?? 0;
      v.shareInProduct = total > 0 ? v.netQty / total : 0;
    }
    const sortOrder = new Map(productRows.map((p) => [p.id, p.sort_order]));
    variants.sort((a, b) => (sortOrder.get(a.productId ?? -1) ?? 1e9) - (sortOrder.get(b.productId ?? -1) ?? 1e9));

    const customStat = productStats.get("custom");
    const custom = {
      soldQty: customStat?.soldQty ?? 0,
      refundedQty: customStat?.refundedQty ?? 0,
      netQty: customStat?.netQty ?? 0,
      netSales: customStat?.netSales ?? 0,
      items: [...customItems.values()].sort((a, b) => b.netSales - a.netSales),
    };

    // ── Payment methods (manual receipt ledger)
    const methods: MethodStat[] = METHODS.map((m) => {
      const inAmount = sum(payments.filter((p) => p.method === m && p.direction === "in").map((p) => p.amount));
      const outAmount = sum(payments.filter((p) => p.method === m && p.direction === "out").map((p) => p.amount));
      return {
        method: m,
        orderCount: completed.filter((o) => o.payment_method === m).length,
        inAmount,
        outAmount,
        netAmount: inAmount - outAmount,
      };
    });
    const ledgerNetTotal = sum(methods.map((m) => m.netAmount));

    // ── Reconciliation per order
    const ledgerByOrder = new Map<number, number>();
    for (const p of payments) ledgerByOrder.set(p.order_id, (ledgerByOrder.get(p.order_id) ?? 0) + (p.direction === "in" ? p.amount : -p.amount));
    const diffs: ReconciliationDiff[] = [];
    for (const o of orders) {
      const ledgerNet = ledgerByOrder.get(o.id) ?? 0;
      const net = netTotalOf(o);
      if (ledgerNet === net) continue;
      diffs.push({ orderId: o.id, orderNo: o.order_no, netTotal: net, ledgerNet, diff: ledgerNet - net, reasons: this.diffReasons(o.id) });
    }

    // ── Time buckets (local time zone)
    const hourly = new Map<string, TimeBucket>();
    const daily = new Map<string, TimeBucket>();
    for (const o of completed) {
      const zp = zonedParts(Date.parse(o.created_at), tz);
      const hKey = String(zp.hour).padStart(2, "0");
      const h = hourly.get(hKey) ?? { key: hKey, label: `${hKey}시`, orderCount: 0, quantity: 0, netSales: 0 };
      h.orderCount += 1;
      h.quantity += o.quantity_total - o.refunded_quantity;
      h.netSales += netTotalOf(o);
      hourly.set(hKey, h);
      const d = daily.get(zp.date) ?? { key: zp.date, label: zp.date.slice(5).replace("-", "/"), orderCount: 0, quantity: 0, netSales: 0 };
      d.orderCount += 1;
      d.quantity += o.quantity_total - o.refunded_quantity;
      d.netSales += netTotalOf(o);
      daily.set(zp.date, d);
    }
    const hourlyList = [...hourly.values()].sort((a, b) => a.key.localeCompare(b.key));
    const dailyList = [...daily.values()].sort((a, b) => a.key.localeCompare(b.key));
    const peak = (key: "netSales" | "quantity") =>
      hourlyList.length ? hourlyList.reduce((best, b) => (b[key] > best[key] ? b : best)) : null;

    const ranked = products.filter((p) => !p.isCustom && p.netQty > 0);
    const cashNet = methods.find((m) => m.method === "cash")!.netAmount;
    const cashbox = this.settings.get("cashbox");

    return {
      generatedAt: nowIso(),
      timeZone: tz,
      range,
      summary: {
        grossSales,
        itemDiscountTotal,
        orderDiscountTotal,
        discountTotal: itemDiscountTotal + orderDiscountTotal,
        salesAfterDiscount,
        refundTotal,
        netSales,
        orderCount: completed.length,
        validOrderCount: validOrders.length,
        cancelledCount: orders.length - completed.length,
        refundOrderCount: completed.filter((o) => o.refunded_quantity > 0).length,
        freeOrderCount: completed.filter((o) => o.total === 0).length,
        editedOrderCount: orders.filter((o) => o.revision_no > 1).length,
        quantityTotal,
        refundedQuantity,
        netQuantity: quantityTotal - refundedQuantity,
        netPieces,
        avgOrderValue: validOrders.length ? Math.round(netSales / validOrders.length) : 0,
      },
      products,
      variants,
      custom,
      methods,
      hourly: hourlyList,
      daily: dailyList,
      peakHourBySales: peak("netSales"),
      peakHourByQuantity: peak("quantity"),
      topByQuantity: [...ranked].sort((a, b) => b.netQty - a.netQty || b.netSales - a.netSales).slice(0, 5),
      topBySales: [...ranked].sort((a, b) => b.netSales - a.netSales || b.netQty - a.netQty).slice(0, 5),
      unsold: products.filter((p) => !p.isCustom && p.active && p.soldQty === 0),
      reconciliation: {
        orderNetTotal: netSales,
        productNetTotal,
        ledgerNetTotal,
        ordersMatchProducts: netSales === productNetTotal,
        ledgerMatchesOrders: netSales === ledgerNetTotal,
        diffs,
      },
      cash: {
        openingFloat: cashbox.openingFloat,
        cashNet,
        expectedDrawer: cashbox.openingFloat + cashNet,
        countedCash: cashbox.countedCash,
        drawerDiff: cashbox.countedCash === null ? null : cashbox.countedCash - (cashbox.openingFloat + cashNet),
      },
      booth: {
        boothName: booth.boothName,
        eventName: booth.eventName,
        logoUrl: mediaUrl(booth.logoPath),
      },
    };
  }

  private diffReasons(orderId: number): string[] {
    const reasons: string[] = [];
    const unsettled = this.db.all<{ diff: number }>(
      "SELECT diff FROM order_revisions WHERE order_id = ? AND settlement = 'unsettled'",
      orderId,
    );
    for (const r of unsettled) reasons.push(`판매 수정 차액 미정산 (${r.diff > 0 ? "+" : ""}${r.diff.toLocaleString("ko-KR")}원)`);
    const noReturn = this.db.all<{ amount: number }>("SELECT amount FROM refunds WHERE order_id = ? AND return_method = 'none'", orderId);
    for (const r of noReturn) reasons.push(`반환 기록 없는 환불 (${r.amount.toLocaleString("ko-KR")}원)`);
    const manual = this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM payments WHERE order_id = ? AND source = 'manual' AND voided_at IS NULL", orderId)?.c ?? 0;
    if (manual > 0) reasons.push("수동 수납·반환 기록 포함");
    if (reasons.length === 0) reasons.push("수납 기록과 판매 금액이 다릅니다");
    return reasons;
  }
}
