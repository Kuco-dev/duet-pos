import type { Db } from "../db/database.ts";
import type {
  CancelInput,
  CheckoutInput,
  HistoryEntry,
  MemoInput,
  OrderDetail,
  OrderDisplayStatus,
  OrderItem,
  OrderListResult,
  OrderQuery,
  OrderSummary,
  PaymentMethod,
  PaymentMethodChangeInput,
  PaymentRecord,
  PaymentRecordInput,
  RefundInput,
  RefundRecord,
  ReviseOrderInput,
  RevisionRecord,
} from "../../shared/types.ts";
import { MAX_UNIT_PRICE, assertQuantity, assertWon, priceOrder, refundValue } from "../../shared/money.ts";
import { HttpError, badRequest, conflict, dateRangeToUtc, isDateString, notFound, nowIso, zonedParts } from "../util.ts";
import type { CatalogService } from "./catalog.ts";
import type { CartService } from "./cart.ts";
import { validateDiscount, wrapPricing } from "./cart.ts";
import type { SettingsService } from "./settings.ts";
import { writeAudit } from "./audit.ts";
import {
  type LineSnapshot,
  type PricedOrderLine,
  customSnapshot,
  insertOrderItems,
  snapshotFromCatalog,
  toDiscount,
} from "./orderSnapshot.ts";

export interface OrderRow {
  id: number;
  order_no: string;
  status: "completed" | "cancelled";
  version: number;
  revision_no: number;
  cart_id: number | null;
  idempotency_key: string | null;
  payment_method: PaymentMethod;
  subtotal: number;
  item_discount_total: number;
  order_discount_type: string | null;
  order_discount_value: number;
  order_discount: number;
  discount_total: number;
  total: number;
  quantity_total: number;
  refunded_total: number;
  refunded_quantity: number;
  cash_received: number | null;
  change_given: number | null;
  memo: string;
  created_at: string;
  updated_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

export interface OrderItemRow {
  id: number;
  order_id: number;
  line_no: number;
  product_id: number | null;
  variant_id: number | null;
  is_custom: number;
  product_code: string | null;
  product_name: string;
  variant_name: string | null;
  category_name: string | null;
  custom_memo: string;
  unit_label: string;
  pieces_per_unit: number;
  piece_label: string;
  list_price: number | null;
  unit_price: number;
  quantity: number;
  gross: number;
  discount_type: string | null;
  discount_value: number;
  item_discount: number;
  order_discount_share: number;
  net: number;
  refunded_quantity: number;
  refunded_amount: number;
}

interface PaymentRow {
  id: number;
  order_id: number;
  direction: "in" | "out";
  method: PaymentMethod;
  amount: number;
  source: PaymentRecord["source"];
  occurred_at: string;
  recorded_at: string;
  voided_at: string | null;
  note: string;
}

const HISTORY_LABELS: Record<string, string> = {
  "order.create": "판매 등록",
  "order.revise": "판매 수정",
  "order.payment_method": "결제수단 정정",
  "order.refund": "환불",
  "order.cancel": "주문 취소",
  "order.memo": "메모 수정",
  "order.payment_record": "수납 기록 조정",
};

const METHOD_LABEL: Record<PaymentMethod, string> = { cash: "현금", transfer: "계좌이체" };

export function displayStatus(o: Pick<OrderRow, "status" | "refunded_quantity" | "quantity_total">): OrderDisplayStatus {
  if (o.status === "cancelled") return "cancelled";
  if (o.refunded_quantity > 0 && o.refunded_quantity >= o.quantity_total) return "refunded";
  if (o.refunded_quantity > 0) return "partially_refunded";
  return "completed";
}

export function netTotalOf(o: Pick<OrderRow, "status" | "total" | "refunded_total">): number {
  return o.status === "cancelled" ? 0 : o.total - o.refunded_total;
}

function assertMethod(m: unknown): PaymentMethod {
  if (m !== "cash" && m !== "transfer") throw badRequest("결제수단은 현금 또는 계좌이체여야 합니다.");
  return m;
}

function cleanReason(reason: unknown, required: boolean): string {
  const r = typeof reason === "string" ? reason.trim().slice(0, 300) : "";
  if (required && !r) throw badRequest("사유를 입력하세요.");
  return r;
}

export class OrderService {
  private db: Db;
  private catalog: CatalogService;
  private cart: CartService;
  private settings: SettingsService;

  constructor(db: Db, catalog: CatalogService, cart: CartService, settings: SettingsService) {
    this.db = db;
    this.catalog = catalog;
    this.cart = cart;
    this.settings = settings;
  }

  row(id: number): OrderRow {
    const r = this.db.get<OrderRow>("SELECT * FROM orders WHERE id = ?", id);
    if (!r) throw notFound("주문을 찾을 수 없습니다.");
    return r;
  }

  private items(orderId: number): OrderItemRow[] {
    return this.db.all<OrderItemRow>("SELECT * FROM order_items WHERE order_id = ? ORDER BY line_no", orderId);
  }

  private assertVersion(order: OrderRow, expected: unknown): void {
    if (order.version !== expected) {
      throw conflict("ORDER_VERSION_MISMATCH", "다른 기기에서 이 주문이 먼저 변경되었습니다. 주문을 다시 불러온 뒤 시도하세요.", {
        currentVersion: order.version,
      });
    }
  }

  private nextOrderNo(): string {
    const { date } = zonedParts(Date.now(), this.settings.get("booth").timeZone);
    const prefix = date.slice(2).replaceAll("-", "");
    const max =
      this.db.get<{ m: number | null }>(
        "SELECT MAX(CAST(substr(order_no, 8) AS INTEGER)) AS m FROM orders WHERE order_no LIKE ?",
        `${prefix}-%`,
      )?.m ?? 0;
    return `${prefix}-${String(max + 1).padStart(3, "0")}`;
  }

  private insertPayment(p: {
    orderId: number;
    direction: "in" | "out";
    method: PaymentMethod;
    amount: number;
    source: PaymentRecord["source"];
    refId?: number | null;
    adjustmentId?: number | null;
    occurredAt?: string;
    note?: string;
  }): number | null {
    if (p.amount <= 0) return null;
    const now = nowIso();
    return this.db.run(
      `INSERT INTO payments (order_id, direction, method, amount, source, ref_id, adjustment_id, occurred_at, recorded_at, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.orderId,
      p.direction,
      p.method,
      p.amount,
      p.source,
      p.refId ?? null,
      p.adjustmentId ?? null,
      p.occurredAt ?? now,
      now,
      p.note ?? "",
    ).lastInsertRowid;
  }

  private activePayments(orderId: number): PaymentRow[] {
    return this.db.all<PaymentRow>("SELECT * FROM payments WHERE order_id = ? AND voided_at IS NULL ORDER BY id", orderId);
  }

  ledgerNet(orderId: number): number {
    return this.activePayments(orderId).reduce((a, p) => a + (p.direction === "in" ? p.amount : -p.amount), 0);
  }

  private insertAdjustment(orderId: number, kind: "method_correction" | "amount_correction" | "void", reason: string, before: unknown, after: unknown): number {
    return this.db.run(
      `INSERT INTO payment_adjustments (order_id, kind, reason, before_json, after_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      orderId,
      kind,
      reason,
      JSON.stringify(before),
      JSON.stringify(after),
      nowIso(),
    ).lastInsertRowid;
  }

  private voidPayment(paymentId: number, adjustmentId: number): void {
    this.db.run("UPDATE payments SET voided_at = ?, voided_by = ? WHERE id = ? AND voided_at IS NULL", nowIso(), adjustmentId, paymentId);
  }

  private revisionSnapshot(order: OrderRow, items: OrderItemRow[]) {
    return {
      paymentMethod: order.payment_method,
      memo: order.memo,
      subtotal: order.subtotal,
      discountTotal: order.discount_total,
      orderDiscount: toDiscount(order.order_discount_type, order.order_discount_value),
      total: order.total,
      items: items.map((i) => ({
        productId: i.product_id,
        variantId: i.variant_id,
        isCustom: i.is_custom === 1,
        productCode: i.product_code,
        productName: i.product_name,
        variantName: i.variant_name,
        customMemo: i.custom_memo,
        unitPrice: i.unit_price,
        quantity: i.quantity,
        discount: toDiscount(i.discount_type, i.discount_value),
        itemDiscount: i.item_discount,
        orderDiscountShare: i.order_discount_share,
        net: i.net,
      })),
    };
  }

  private insertRevision(
    order: OrderRow,
    kind: "original" | "edit" | "payment_method",
    reason: string,
    beforeTotal: number | null,
    settlement: "none" | "correction" | "actual" | "unsettled",
    settlementMethod: PaymentMethod | null,
  ): number {
    return this.db.run(
      `INSERT INTO order_revisions (order_id, revision_no, kind, reason, before_total, after_total, diff, settlement, settlement_method, snapshot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      order.id,
      order.revision_no,
      kind,
      reason,
      beforeTotal,
      order.total,
      beforeTotal === null ? 0 : order.total - beforeTotal,
      settlement,
      settlementMethod,
      JSON.stringify(this.revisionSnapshot(order, this.items(order.id))),
      nowIso(),
    ).lastInsertRowid;
  }

  // ─────────── Checkout ───────────

  findByIdempotencyKey(key: string): OrderRow | undefined {
    return this.db.get<OrderRow>("SELECT * FROM orders WHERE idempotency_key = ?", key);
  }

  checkout(input: CheckoutInput, deviceId: string | null): { replayed: boolean; orderId: number } {
    if (typeof input.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{8,80}$/.test(input.idempotencyKey)) {
      throw badRequest("요청 식별자가 올바르지 않습니다.");
    }
    const method = assertMethod(input.paymentMethod);
    return this.db.tx(() => {
      const byKey = this.findByIdempotencyKey(input.idempotencyKey);
      if (byKey) {
        if (byKey.cart_id !== input.cartId) {
          throw conflict("IDEMPOTENCY_KEY_REUSED", "이미 다른 주문에 사용된 요청입니다. 화면을 새로고침하세요.");
        }
        return { replayed: true, orderId: byKey.id };
      }
      const byCart = this.db.get<OrderRow>("SELECT * FROM orders WHERE cart_id = ?", input.cartId);
      if (byCart) return { replayed: true, orderId: byCart.id };

      const { cart, resolved, orderDiscount, pricing } = this.cart.priceForCheckout(input.cartId, input.cartVersion);
      let cashReceived: number | null = null;
      let change: number | null = null;
      if (method === "cash") {
        cashReceived = input.cashReceived ?? cart.cash_received ?? null;
        if (cashReceived !== null) {
          wrapPricing(() => assertWon(cashReceived!, "받은 금액"));
          if (cashReceived < pricing.total) throw badRequest("받은 금액이 결제 금액보다 적습니다.");
          change = cashReceived - pricing.total;
        }
      }
      const now = nowIso();
      const orderNo = this.nextOrderNo();
      const orderId = this.db.run(
        `INSERT INTO orders (order_no, status, cart_id, cart_version, idempotency_key, payment_method, subtotal, item_discount_total,
           order_discount_type, order_discount_value, order_discount, discount_total, total, quantity_total, cash_received,
           change_given, memo, created_at, updated_at)
         VALUES (?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        orderNo,
        cart.id,
        cart.version,
        input.idempotencyKey,
        method,
        pricing.subtotal,
        pricing.itemDiscountTotal,
        orderDiscount?.type ?? null,
        orderDiscount?.value ?? 0,
        pricing.orderDiscount,
        pricing.discountTotal,
        pricing.total,
        pricing.quantityTotal,
        cashReceived,
        change,
        cart.memo,
        now,
        now,
      ).lastInsertRowid;

      const lines: PricedOrderLine[] = resolved.map(({ row, snap }, i) => ({
        ...snap,
        customMemo: row.custom_memo,
        unitPrice: row.unit_price,
        quantity: row.quantity,
        discount: toDiscount(row.discount_type, row.discount_value),
        ...pricing.lines[i],
      }));
      insertOrderItems(this.db, orderId, lines);
      this.insertPayment({ orderId, direction: "in", method, amount: pricing.total, source: "checkout", occurredAt: now });
      this.insertRevision(this.row(orderId), "original", "", null, "none", null);
      writeAudit(this.db, {
        action: "order.create",
        entity: "order",
        entityId: orderId,
        after: { orderNo, total: pricing.total, paymentMethod: method, cartVersion: cart.version },
        deviceId,
      });
      this.cart.closeAfterCheckout(cart.id);
      return { replayed: false, orderId };
    });
  }

  // ─────────── Queries ───────────

  private summarize(o: OrderRow, items: OrderItemRow[]): OrderSummary {
    const preview = items
      .slice(0, 4)
      .map((i) => `${i.product_name}${i.variant_name ? `(${i.variant_name})` : ""}×${i.quantity}`)
      .join(", ");
    return {
      id: o.id,
      orderNo: o.order_no,
      status: o.status,
      displayStatus: displayStatus(o),
      version: o.version,
      revisionNo: o.revision_no,
      edited: o.revision_no > 1,
      paymentMethod: o.payment_method,
      subtotal: o.subtotal,
      discountTotal: o.discount_total,
      total: o.total,
      refundedTotal: o.refunded_total,
      netTotal: netTotalOf(o),
      quantityTotal: o.quantity_total,
      refundedQuantity: o.refunded_quantity,
      memo: o.memo,
      itemsPreview: items.length > 4 ? `${preview} 외 ${items.length - 4}건` : preview,
      createdAt: o.created_at,
      updatedAt: o.updated_at,
    };
  }

  list(query: OrderQuery): OrderListResult {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.q?.trim()) {
      const q = `%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(
        `(o.order_no LIKE ? ESCAPE '\\' OR o.memo LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND
          (i.product_name LIKE ? ESCAPE '\\' OR i.variant_name LIKE ? ESCAPE '\\' OR i.product_code = ?)))`,
      );
      params.push(q, q, q, q, query.q.trim());
    }
    if ((query.from && !isDateString(query.from)) || (query.to && !isDateString(query.to))) throw badRequest("날짜 형식이 올바르지 않습니다.");
    const { fromIso, toIso } = dateRangeToUtc(query.from, query.to, this.settings.get("booth").timeZone);
    if (fromIso) {
      where.push("o.created_at >= ?");
      params.push(fromIso);
    }
    if (toIso) {
      where.push("o.created_at < ?");
      params.push(toIso);
    }
    if (query.method) {
      where.push("o.payment_method = ?");
      params.push(assertMethod(query.method));
    }
    switch (query.status) {
      case "completed":
        where.push("o.status = 'completed' AND o.refunded_quantity = 0");
        break;
      case "partially_refunded":
        where.push("o.status = 'completed' AND o.refunded_quantity > 0 AND o.refunded_quantity < o.quantity_total");
        break;
      case "refunded":
        where.push("o.status = 'completed' AND o.refunded_quantity > 0 AND o.refunded_quantity >= o.quantity_total");
        break;
      case "cancelled":
        where.push("o.status = 'cancelled'");
        break;
      case "edited":
        where.push("o.revision_no > 1");
        break;
    }
    const order =
      query.sort === "oldest"
        ? "o.created_at ASC, o.id ASC"
        : query.sort === "amount_desc"
          ? "o.total DESC, o.id DESC"
          : query.sort === "amount_asc"
            ? "o.total ASC, o.id ASC"
            : "o.created_at DESC, o.id DESC";
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 500);
    const offset = Math.max(Number(query.offset) || 0, 0);
    const total = this.db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM orders o ${whereSql}`, ...params)?.c ?? 0;
    const rows = this.db.all<OrderRow>(`SELECT o.* FROM orders o ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, limit, offset);
    const itemsByOrder = new Map<number, OrderItemRow[]>();
    if (rows.length) {
      const ids = rows.map((r) => r.id);
      const items = this.db.all<OrderItemRow>(
        `SELECT * FROM order_items WHERE order_id IN (${ids.map(() => "?").join(",")}) ORDER BY order_id, line_no`,
        ...ids,
      );
      for (const it of items) {
        const list = itemsByOrder.get(it.order_id) ?? [];
        list.push(it);
        itemsByOrder.set(it.order_id, list);
      }
    }
    return { orders: rows.map((r) => this.summarize(r, itemsByOrder.get(r.id) ?? [])), total };
  }

  detail(id: number): OrderDetail {
    const o = this.row(id);
    const items = this.items(id);
    const payments = this.db.all<PaymentRow>("SELECT * FROM payments WHERE order_id = ? ORDER BY id", id);
    const refunds = this.db.all<{
      id: number;
      kind: "partial" | "full";
      amount: number;
      quantity: number;
      reason: string;
      return_method: PaymentMethod | "none";
      created_at: string;
    }>("SELECT * FROM refunds WHERE order_id = ? ORDER BY id", id);
    const refundItems = this.db.all<{ refund_id: number; order_item_id: number; quantity: number; amount: number }>(
      "SELECT ri.* FROM refund_items ri JOIN refunds r ON r.id = ri.refund_id WHERE r.order_id = ? ORDER BY ri.id",
      id,
    );
    const itemNames = new Map(items.map((i) => [i.id, i]));
    const revisions = this.db.all<{
      id: number;
      revision_no: number;
      kind: RevisionRecord["kind"];
      reason: string;
      before_total: number | null;
      after_total: number;
      diff: number;
      settlement: RevisionRecord["settlement"];
      settlement_method: PaymentMethod | null;
      snapshot: string;
      created_at: string;
    }>("SELECT * FROM order_revisions WHERE order_id = ? ORDER BY revision_no", id);
    const logs = this.db.all<{ id: number; at: string; action: string; reason: string; before_json: string | null; after_json: string | null }>(
      "SELECT id, at, action, reason, before_json, after_json FROM audit_logs WHERE entity = 'order' AND entity_id = ? ORDER BY at, id",
      String(id),
    );
    const ledgerNet = payments.filter((p) => !p.voided_at).reduce((a, p) => a + (p.direction === "in" ? p.amount : -p.amount), 0);
    const netTotal = netTotalOf(o);
    const orderItems: OrderItem[] = items.map((i) => ({
      id: i.id,
      lineNo: i.line_no,
      productId: i.product_id,
      variantId: i.variant_id,
      isCustom: i.is_custom === 1,
      productCode: i.product_code,
      productName: i.product_name,
      variantName: i.variant_name,
      categoryName: i.category_name,
      customMemo: i.custom_memo,
      unitLabel: i.unit_label,
      piecesPerUnit: i.pieces_per_unit,
      pieceLabel: i.piece_label,
      listPrice: i.list_price,
      unitPrice: i.unit_price,
      quantity: i.quantity,
      gross: i.gross,
      discount: toDiscount(i.discount_type, i.discount_value),
      itemDiscount: i.item_discount,
      orderDiscountShare: i.order_discount_share,
      net: i.net,
      refundedQuantity: i.refunded_quantity,
      refundedAmount: i.refunded_amount,
    }));
    const reviseBlockedReason =
      o.status === "cancelled"
        ? "취소된 주문은 수정할 수 없습니다."
        : o.refunded_quantity > 0
          ? "환불이 발생한 주문은 상품·금액을 수정할 수 없습니다. 결제수단 정정과 메모 수정만 가능하며, 필요하면 남은 수량을 환불한 뒤 주문 복제로 다시 판매하세요."
          : null;
    return {
      ...this.summarize(o, items),
      itemDiscountTotal: o.item_discount_total,
      orderDiscount: toDiscount(o.order_discount_type, o.order_discount_value),
      orderDiscountAmount: o.order_discount,
      cashReceived: o.cash_received,
      changeGiven: o.change_given,
      cancelledAt: o.cancelled_at,
      cancelReason: o.cancel_reason,
      items: orderItems,
      payments: payments.map((p) => ({
        id: p.id,
        direction: p.direction,
        method: p.method,
        amount: p.amount,
        source: p.source,
        occurredAt: p.occurred_at,
        recordedAt: p.recorded_at,
        voidedAt: p.voided_at,
        note: p.note,
      })),
      refunds: refunds.map(
        (r): RefundRecord => ({
          id: r.id,
          kind: r.kind,
          amount: r.amount,
          quantity: r.quantity,
          reason: r.reason,
          returnMethod: r.return_method,
          createdAt: r.created_at,
          items: refundItems
            .filter((ri) => ri.refund_id === r.id)
            .map((ri) => ({
              orderItemId: ri.order_item_id,
              productName: itemNames.get(ri.order_item_id)?.product_name ?? "삭제된 항목",
              variantName: itemNames.get(ri.order_item_id)?.variant_name ?? null,
              quantity: ri.quantity,
              amount: ri.amount,
            })),
        }),
      ),
      revisions: revisions.map((r) => ({
        id: r.id,
        revisionNo: r.revision_no,
        kind: r.kind,
        reason: r.reason,
        beforeTotal: r.before_total,
        afterTotal: r.after_total,
        diff: r.diff,
        settlement: r.settlement,
        settlementMethod: r.settlement_method,
        createdAt: r.created_at,
        snapshot: JSON.parse(r.snapshot),
      })),
      history: logs.map(
        (l): HistoryEntry => ({
          id: l.id,
          at: l.at,
          action: l.action,
          label: HISTORY_LABELS[l.action] ?? l.action,
          reason: l.reason,
          before: l.before_json ? JSON.parse(l.before_json) : null,
          after: l.after_json ? JSON.parse(l.after_json) : null,
        }),
      ),
      ledgerNet,
      ledgerDiff: ledgerNet - netTotal,
      canRevise: reviseBlockedReason === null,
      reviseBlockedReason,
      canCancel: o.status === "completed" && o.refunded_quantity === 0,
      canRefund: o.status === "completed" && o.refunded_quantity < o.quantity_total,
    };
  }

  // ─────────── Revision (판매 수정) ───────────

  revise(id: number, input: ReviseOrderInput, deviceId: string | null): OrderDetail {
    const reason = cleanReason(input.reason, false);
    const method = assertMethod(input.paymentMethod);
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw badRequest("주문에는 최소 1개의 상품이 있어야 합니다. 전체를 없애려면 주문 취소를 사용하세요.");
    }
    if (input.items.length > 200) throw badRequest("주문 항목이 너무 많습니다.");
    const orderDiscount = validateDiscount(input.orderDiscount);

    this.db.tx(() => {
      const order = this.row(id);
      this.assertVersion(order, input.expectedVersion);
      if (order.status !== "completed") throw badRequest("취소된 주문은 수정할 수 없습니다.");
      if (order.refunded_quantity > 0) {
        throw new HttpError(409, "ORDER_HAS_REFUNDS", "환불이 발생한 주문은 상품·금액을 수정할 수 없습니다.");
      }
      const existing = new Map(this.items(id).map((i) => [i.id, i]));

      const snaps: (LineSnapshot & { unitPrice: number; quantity: number; discount: ReturnType<typeof validateDiscount> })[] =
        input.items.map((line) => {
          wrapPricing(() => {
            assertWon(line.unitPrice, "판매 단가", MAX_UNIT_PRICE);
            assertQuantity(line.quantity);
          });
          const discount = validateDiscount(line.discount);
          let snap: LineSnapshot;
          const from = line.fromItemId != null ? existing.get(line.fromItemId) : undefined;
          if (line.fromItemId != null && !from) throw badRequest("주문에 없는 항목입니다. 주문을 다시 불러오세요.");
          if (from) {
            snap = {
              productId: from.product_id,
              variantId: from.variant_id,
              isCustom: from.is_custom === 1,
              productCode: from.product_code,
              productName: from.product_name,
              variantName: from.variant_name,
              categoryName: from.category_name,
              customMemo: from.custom_memo,
              unitLabel: from.unit_label,
              piecesPerUnit: from.pieces_per_unit,
              pieceLabel: from.piece_label,
              listPrice: from.list_price,
            };
            if (snap.isCustom) {
              if (line.name !== undefined) snap.productName = line.name.trim().slice(0, 60) || "기타";
              if (line.customMemo !== undefined) snap.customMemo = line.customMemo.trim().slice(0, 200);
            } else if (line.variantId !== undefined && line.variantId !== from.variant_id && from.product_id !== null) {
              const fresh = snapshotFromCatalog(this.db, this.catalog, from.product_id, line.variantId);
              snap = { ...snap, variantId: fresh.variantId, variantName: fresh.variantName, listPrice: fresh.listPrice };
            }
          } else if (line.isCustom) {
            snap = customSnapshot(this.db, this.catalog, line.name ?? "", line.customMemo ?? "");
          } else {
            if (typeof line.productId !== "number") throw badRequest("상품을 선택하세요.");
            snap = snapshotFromCatalog(this.db, this.catalog, line.productId, line.variantId ?? null);
          }
          return { ...snap, unitPrice: line.unitPrice, quantity: line.quantity, discount };
        });

      const pricing = wrapPricing(() => priceOrder(snaps, orderDiscount));
      const diff = pricing.total - order.total;
      const settlement = diff === 0 ? "none" : input.settlement;
      if (diff !== 0 && settlement !== "correction" && settlement !== "actual" && settlement !== "unsettled") {
        throw badRequest("금액 차이의 처리 방식을 선택하세요.");
      }
      const settlementMethod = settlement === "actual" ? assertMethod(input.settlementMethod ?? method) : null;
      const beforeDetail = this.revisionSnapshot(order, [...existing.values()]);

      this.db.run("DELETE FROM order_items WHERE order_id = ?", id);
      insertOrderItems(
        this.db,
        id,
        snaps.map((s, i) => ({ ...s, ...pricing.lines[i] })),
      );
      this.db.run(
        `UPDATE orders SET payment_method = ?, subtotal = ?, item_discount_total = ?, order_discount_type = ?, order_discount_value = ?,
           order_discount = ?, discount_total = ?, total = ?, quantity_total = ?, memo = ?, version = version + 1,
           revision_no = revision_no + 1, updated_at = ? WHERE id = ?`,
        method,
        pricing.subtotal,
        pricing.itemDiscountTotal,
        orderDiscount?.type ?? null,
        orderDiscount?.value ?? 0,
        pricing.orderDiscount,
        pricing.discountTotal,
        pricing.total,
        pricing.quantityTotal,
        (input.memo ?? "").trim().slice(0, 500),
        nowIso(),
        id,
      );
      const updated = this.row(id);
      const revisionId = this.insertRevision(updated, "edit", reason, order.total, settlement, settlementMethod);

      if (settlement === "correction") {
        // Entry error: the money actually collected was the corrected total, at the original sale time.
        const adj = this.insertAdjustment(id, "amount_correction", reason, { ledgerNet: this.ledgerNet(id) }, { total: pricing.total, method });
        this.db.run("UPDATE payment_adjustments SET revision_id = ? WHERE id = ?", revisionId, adj);
        for (const p of this.activePayments(id)) this.voidPayment(p.id, adj);
        this.insertPayment({
          orderId: id,
          direction: "in",
          method,
          amount: pricing.total,
          source: "correction",
          adjustmentId: adj,
          occurredAt: order.created_at,
          note: "판매 수정(입력 오류 정정)",
        });
      } else {
        if (method !== order.payment_method) this.correctReceiptMethod(id, method, reason, revisionId);
        if (settlement === "actual") {
          this.insertPayment({
            orderId: id,
            direction: diff > 0 ? "in" : "out",
            method: settlementMethod!,
            amount: Math.abs(diff),
            source: "revision",
            refId: revisionId,
            note: diff > 0 ? "판매 수정 추가 수납" : "판매 수정 차액 반환",
          });
        }
      }
      writeAudit(this.db, {
        action: "order.revise",
        entity: "order",
        entityId: id,
        before: beforeDetail,
        after: { ...this.revisionSnapshot(updated, this.items(id)), diff, settlement, settlementMethod },
        reason,
        deviceId,
      });
    });
    return this.detail(id);
  }

  /** Re-records the original receipt rows under a new method; amounts and times are unchanged. */
  private correctReceiptMethod(orderId: number, method: PaymentMethod, reason: string, revisionId: number | null): void {
    const targets = this.activePayments(orderId).filter(
      (p) => p.direction === "in" && (p.source === "checkout" || p.source === "correction") && p.method !== method,
    );
    if (targets.length === 0) return;
    const adj = this.insertAdjustment(
      orderId,
      "method_correction",
      reason,
      targets.map((t) => ({ id: t.id, method: t.method, amount: t.amount })),
      { method },
    );
    if (revisionId) this.db.run("UPDATE payment_adjustments SET revision_id = ? WHERE id = ?", revisionId, adj);
    for (const t of targets) {
      this.voidPayment(t.id, adj);
      this.insertPayment({
        orderId,
        direction: "in",
        method,
        amount: t.amount,
        source: "correction",
        adjustmentId: adj,
        occurredAt: t.occurred_at,
        note: `결제수단 정정 (${METHOD_LABEL[t.method]} → ${METHOD_LABEL[method]})`,
      });
    }
  }

  changePaymentMethod(id: number, input: PaymentMethodChangeInput, deviceId: string | null): OrderDetail {
    const method = assertMethod(input.paymentMethod);
    const reason = cleanReason(input.reason, false);
    this.db.tx(() => {
      const order = this.row(id);
      this.assertVersion(order, input.expectedVersion);
      if (order.status !== "completed") throw badRequest("취소된 주문의 결제수단은 변경할 수 없습니다.");
      if (order.payment_method === method) throw badRequest("이미 같은 결제수단입니다.");
      this.db.run(
        "UPDATE orders SET payment_method = ?, version = version + 1, revision_no = revision_no + 1, updated_at = ? WHERE id = ?",
        method,
        nowIso(),
        id,
      );
      const updated = this.row(id);
      const revisionId = this.insertRevision(updated, "payment_method", reason, order.total, "correction", method);
      this.correctReceiptMethod(id, method, reason, revisionId);
      writeAudit(this.db, {
        action: "order.payment_method",
        entity: "order",
        entityId: id,
        before: { paymentMethod: order.payment_method },
        after: { paymentMethod: method },
        reason,
        deviceId,
      });
    });
    return this.detail(id);
  }

  updateMemo(id: number, input: MemoInput, deviceId: string | null): OrderDetail {
    const memo = typeof input.memo === "string" ? input.memo.trim().slice(0, 500) : "";
    this.db.tx(() => {
      const order = this.row(id);
      this.assertVersion(order, input.expectedVersion);
      this.db.run("UPDATE orders SET memo = ?, version = version + 1, updated_at = ? WHERE id = ?", memo, nowIso(), id);
      writeAudit(this.db, { action: "order.memo", entity: "order", entityId: id, before: { memo: order.memo }, after: { memo }, deviceId });
    });
    return this.detail(id);
  }

  // ─────────── Refunds / cancel ───────────

  refund(id: number, input: RefundInput, deviceId: string | null): OrderDetail {
    const reason = cleanReason(input.reason, true);
    const returnMethod = input.returnMethod === "none" ? "none" : assertMethod(input.returnMethod);
    this.db.tx(() => {
      const order = this.row(id);
      this.assertVersion(order, input.expectedVersion);
      if (order.status !== "completed") throw badRequest("취소된 주문은 환불할 수 없습니다.");
      const items = this.items(id);
      const byId = new Map(items.map((i) => [i.id, i]));
      const requested = input.full
        ? items.filter((i) => i.quantity > i.refunded_quantity).map((i) => ({ orderItemId: i.id, quantity: i.quantity - i.refunded_quantity }))
        : (input.items ?? []).filter((r) => r.quantity > 0);
      if (requested.length === 0) throw badRequest("환불할 상품과 수량을 선택하세요.");
      const seen = new Set<number>();
      const lines = requested.map((r) => {
        const item = byId.get(r.orderItemId);
        if (!item) throw badRequest("주문에 없는 항목입니다.");
        if (seen.has(item.id)) throw badRequest("같은 항목이 중복되었습니다.");
        seen.add(item.id);
        if (!Number.isInteger(r.quantity) || r.quantity < 1) throw badRequest("환불 수량이 올바르지 않습니다.");
        const remaining = item.quantity - item.refunded_quantity;
        if (r.quantity > remaining) {
          throw badRequest(`${item.product_name}의 환불 가능 수량(${remaining})을 초과했습니다.`);
        }
        return { item, quantity: r.quantity, amount: refundValue(item.net, item.quantity, item.refunded_quantity, r.quantity) };
      });
      const amount = lines.reduce((a, l) => a + l.amount, 0);
      const quantity = lines.reduce((a, l) => a + l.quantity, 0);
      if (order.refunded_total + amount > order.total) throw badRequest("환불 금액이 판매 금액을 초과합니다.");
      const kind = order.refunded_quantity + quantity >= order.quantity_total ? "full" : "partial";
      const refundId = this.db.run(
        "INSERT INTO refunds (order_id, kind, amount, quantity, reason, return_method, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        id,
        kind,
        amount,
        quantity,
        reason,
        returnMethod,
        nowIso(),
      ).lastInsertRowid;
      for (const l of lines) {
        this.db.run(
          "INSERT INTO refund_items (refund_id, order_item_id, quantity, amount) VALUES (?, ?, ?, ?)",
          refundId,
          l.item.id,
          l.quantity,
          l.amount,
        );
        this.db.run(
          "UPDATE order_items SET refunded_quantity = refunded_quantity + ?, refunded_amount = refunded_amount + ? WHERE id = ?",
          l.quantity,
          l.amount,
          l.item.id,
        );
      }
      if (returnMethod !== "none") {
        const paymentId = this.insertPayment({
          orderId: id,
          direction: "out",
          method: returnMethod,
          amount,
          source: "refund",
          refId: refundId,
          note: reason,
        });
        if (paymentId) this.db.run("UPDATE refunds SET payment_id = ? WHERE id = ?", paymentId, refundId);
      }
      this.db.run(
        "UPDATE orders SET refunded_total = refunded_total + ?, refunded_quantity = refunded_quantity + ?, version = version + 1, updated_at = ? WHERE id = ?",
        amount,
        quantity,
        nowIso(),
        id,
      );
      writeAudit(this.db, {
        action: "order.refund",
        entity: "order",
        entityId: id,
        before: { refundedTotal: order.refunded_total, refundedQuantity: order.refunded_quantity },
        after: {
          refundId,
          kind,
          amount,
          quantity,
          returnMethod,
          items: lines.map((l) => ({ name: l.item.product_name, variant: l.item.variant_name, quantity: l.quantity, amount: l.amount })),
        },
        reason,
        deviceId,
      });
    });
    return this.detail(id);
  }

  cancel(id: number, input: CancelInput, deviceId: string | null): OrderDetail {
    const reason = cleanReason(input.reason, true);
    const mode = input.returnMethod;
    if (mode !== "none" && mode !== "void") assertMethod(mode);
    this.db.tx(() => {
      const order = this.row(id);
      this.assertVersion(order, input.expectedVersion);
      if (order.status !== "completed") throw badRequest("이미 취소된 주문입니다.");
      if (order.refunded_quantity > 0) {
        throw new HttpError(409, "ORDER_HAS_REFUNDS", "환불이 진행된 주문은 취소 대신 남은 수량을 환불하세요.");
      }
      const ledger = this.ledgerNet(id);
      if (mode === "none" && ledger > 0) {
        throw badRequest("수납 기록이 있는 주문입니다. 반환 방법(현금·계좌이체) 또는 '입력 오류'를 선택하세요.");
      }
      if (mode === "void") {
        const adj = this.insertAdjustment(id, "void", reason, { ledgerNet: ledger }, { ledgerNet: 0 });
        for (const p of this.activePayments(id)) this.voidPayment(p.id, adj);
      } else if (mode === "cash" || mode === "transfer") {
        this.insertPayment({ orderId: id, direction: "out", method: mode, amount: ledger, source: "cancel", note: reason });
      }
      this.db.run(
        "UPDATE orders SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, version = version + 1, updated_at = ? WHERE id = ?",
        nowIso(),
        reason,
        nowIso(),
        id,
      );
      writeAudit(this.db, {
        action: "order.cancel",
        entity: "order",
        entityId: id,
        before: { status: order.status, total: order.total, ledgerNet: ledger },
        after: { status: "cancelled", returnMethod: mode },
        reason,
        deviceId,
      });
    });
    return this.detail(id);
  }

  /** Manual receipt/return entry, e.g. to settle a revision difference recorded as 미정산. */
  recordPayment(id: number, input: PaymentRecordInput, deviceId: string | null): OrderDetail {
    const reason = cleanReason(input.reason, true);
    const method = assertMethod(input.method);
    if (input.direction !== "in" && input.direction !== "out") throw badRequest("수납/반환 구분이 올바르지 않습니다.");
    wrapPricing(() => assertWon(input.amount, "금액"));
    if (input.amount <= 0) throw badRequest("금액은 1원 이상이어야 합니다.");
    this.db.tx(() => {
      const order = this.row(id);
      this.assertVersion(order, input.expectedVersion);
      const before = this.ledgerNet(id);
      const after = before + (input.direction === "in" ? input.amount : -input.amount);
      if (after < 0) throw badRequest("반환 금액이 수납 금액을 초과합니다.");
      const adj = this.insertAdjustment(id, "amount_correction", reason, { ledgerNet: before }, { ledgerNet: after });
      this.insertPayment({
        orderId: id,
        direction: input.direction,
        method,
        amount: input.amount,
        source: "manual",
        adjustmentId: adj,
        note: reason,
      });
      this.db.run("UPDATE orders SET version = version + 1, updated_at = ? WHERE id = ?", nowIso(), id);
      writeAudit(this.db, {
        action: "order.payment_record",
        entity: "order",
        entityId: id,
        before: { ledgerNet: before },
        after: { ledgerNet: after, direction: input.direction, method, amount: input.amount },
        reason,
        deviceId,
      });
    });
    return this.detail(id);
  }

  cloneToCart(id: number) {
    const items = this.items(id);
    return this.cart.appendLinesFromOrder(
      items.map((i) => ({
        productId: i.product_id,
        variantId: i.variant_id,
        isCustom: i.is_custom === 1,
        name: i.product_name,
        memo: i.custom_memo,
        unitPrice: i.unit_price,
        quantity: i.quantity,
      })),
    );
  }
}
