import type { Db } from "../db/database.ts";
import type {
  AddCustomInput,
  AddItemInput,
  CartLine,
  CartSnapshot,
  HeldCart,
  TransferInfo,
  UpdateCartInput,
  UpdateLineInput,
} from "../../shared/types.ts";
import { type Discount, MAX_UNIT_PRICE, PricingError, assertQuantity, assertWon, priceOrder } from "../../shared/money.ts";
import { createTossTransferLink, isValidAccountNo } from "../../shared/toss.ts";
import { badRequest, conflict, notFound, nowIso } from "../util.ts";
import type { CatalogService } from "./catalog.ts";
import type { SettingsService } from "./settings.ts";
import { mediaUrl } from "./media.ts";
import { customSnapshot, snapshotFromCatalog, toDiscount } from "./orderSnapshot.ts";

interface CartRow {
  id: number;
  status: string;
  version: number;
  payment_method: "cash" | "transfer" | null;
  cash_received: number | null;
  order_discount_type: string | null;
  order_discount_value: number;
  memo: string;
  hold_label: string | null;
  updated_at: string;
  held_at: string | null;
}

interface CartItemRow {
  id: number;
  cart_id: number;
  product_id: number | null;
  variant_id: number | null;
  is_custom: number;
  name: string;
  custom_memo: string;
  unit_price: number;
  quantity: number;
  discount_type: string | null;
  discount_value: number;
  position: number;
}

export function validateDiscount(d: Discount | null | undefined): Discount | null {
  if (!d || d.value === 0) return null;
  if (d.type !== "amount" && d.type !== "percent") throw badRequest("할인 방식이 올바르지 않습니다.");
  if (d.type === "percent") {
    if (!Number.isInteger(d.value) || d.value < 0 || d.value > 100) throw badRequest("할인율은 0~100 사이의 정수여야 합니다.");
  } else {
    try {
      assertWon(d.value, "할인 금액");
    } catch (e) {
      throw badRequest((e as Error).message);
    }
  }
  return d;
}

export function wrapPricing<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof PricingError) throw badRequest(e.message);
    throw e;
  }
}

export class CartService {
  private db: Db;
  private catalog: CatalogService;
  private settings: SettingsService;

  constructor(db: Db, catalog: CatalogService, settings: SettingsService) {
    this.db = db;
    this.catalog = catalog;
    this.settings = settings;
  }

  private activeRow(): CartRow {
    let row = this.db.get<CartRow>("SELECT * FROM carts WHERE status = 'active'");
    if (!row) {
      const now = nowIso();
      this.db.run(
        "INSERT INTO carts (status, payment_method, created_at, updated_at) VALUES ('active', ?, ?, ?)",
        this.settings.get("seller").defaultPaymentMethod,
        now,
        now,
      );
      row = this.db.get<CartRow>("SELECT * FROM carts WHERE status = 'active'")!;
    }
    return row;
  }

  activeCartId(): number {
    return this.activeRow().id;
  }

  private items(cartId: number): CartItemRow[] {
    return this.db.all<CartItemRow>("SELECT * FROM cart_items WHERE cart_id = ? ORDER BY position, id", cartId);
  }

  snapshot(): CartSnapshot {
    return this.buildSnapshot(this.activeRow());
  }

  /** Lines resolved against the catalog for display metadata (image, code, units). */
  private resolveLines(rows: CartItemRow[]) {
    return rows.map((r) => {
      if (r.is_custom === 1 || r.product_id === null) {
        const snap = customSnapshot(this.db, this.catalog, r.name, r.custom_memo);
        return { row: r, snap, imageUrl: null as string | null };
      }
      const snap = snapshotFromCatalog(this.db, this.catalog, r.product_id, r.variant_id);
      const p = this.catalog.productRow(r.product_id);
      const v = r.variant_id ? this.catalog.variantRow(r.variant_id) : null;
      const imageUrl = mediaUrl(v?.image_path ?? null, v?.updated_at) ?? mediaUrl(p.image_path, p.updated_at);
      return { row: r, snap, imageUrl };
    });
  }

  private buildSnapshot(cart: CartRow): CartSnapshot {
    const resolved = this.resolveLines(this.items(cart.id));
    const orderDiscount = toDiscount(cart.order_discount_type, cart.order_discount_value);
    const pricing = priceOrder(
      resolved.map(({ row }) => ({
        unitPrice: row.unit_price,
        quantity: row.quantity,
        discount: toDiscount(row.discount_type, row.discount_value),
      })),
      orderDiscount,
    );
    const lines: CartLine[] = resolved.map(({ row, snap, imageUrl }, i) => ({
      id: row.id,
      productId: row.product_id,
      variantId: row.variant_id,
      isCustom: row.is_custom === 1,
      code: snap.productCode,
      name: snap.productName,
      variantName: snap.variantName,
      customMemo: row.custom_memo,
      imageUrl,
      unitLabel: snap.unitLabel,
      piecesPerUnit: snap.piecesPerUnit,
      pieceLabel: snap.pieceLabel,
      listPrice: snap.listPrice,
      unitPrice: row.unit_price,
      quantity: row.quantity,
      discount: toDiscount(row.discount_type, row.discount_value),
      ...pricing.lines[i],
    }));
    const change =
      cart.payment_method === "cash" && cart.cash_received !== null && cart.cash_received >= pricing.total
        ? cart.cash_received - pricing.total
        : null;
    return {
      id: cart.id,
      version: cart.version,
      lines,
      subtotal: pricing.subtotal,
      itemDiscountTotal: pricing.itemDiscountTotal,
      orderDiscount,
      orderDiscountAmount: pricing.orderDiscount,
      discountTotal: pricing.discountTotal,
      total: pricing.total,
      quantityTotal: pricing.quantityTotal,
      paymentMethod: cart.payment_method,
      cashReceived: cart.cash_received,
      change,
      memo: cart.memo,
      transfer: this.transferInfo(pricing.total),
      updatedAt: cart.updated_at,
    };
  }

  /** Transfer instructions for the given amount, derived from the same state version as the total. */
  transferInfo(total: number): TransferInfo | null {
    const a = this.settings.get("account");
    const kakaoPayQrUrl = mediaUrl(a.kakaoPayQrPath, a.kakaoPayQrPath ?? undefined);
    if (!a.accountNo && !a.tossBank && !a.bankLabel && !kakaoPayQrUrl) return null;
    let deepLink: string | null = null;
    let problem: string | null = null;
    if (!a.tossQrEnabled) problem = "토스 QR이 꺼져 있습니다.";
    else if (!a.tossBank) problem = "토스 딥링크용 은행명이 설정되지 않았습니다.";
    else if (!isValidAccountNo(a.accountNo)) problem = "계좌번호가 올바르지 않습니다.";
    else if (a.includeAmount && total <= 0) problem = "결제 금액이 0원이어서 QR을 만들 수 없습니다.";
    else {
      try {
        deepLink = createTossTransferLink({ bank: a.tossBank, accountNo: a.accountNo, amount: total, includeAmount: a.includeAmount });
      } catch (e) {
        problem = (e as Error).message;
      }
    }
    return {
      bankLabel: a.bankLabel || a.tossBank,
      tossBank: a.tossBank,
      accountNo: a.accountNo,
      holder: a.holder,
      deepLink,
      includeAmount: a.includeAmount,
      problem,
      kakaoPayQrUrl,
    };
  }

  /**
   * Runs a mutation on the active cart inside a transaction and bumps the version.
   * Pricing is re-validated before commit so an invalid cart can never be persisted.
   */
  private mutate(fn: (cart: CartRow) => void): CartSnapshot {
    return this.db.tx(() => {
      const cart = this.activeRow();
      fn(cart);
      this.clampDiscounts(cart.id);
      this.db.run("UPDATE carts SET version = version + 1, updated_at = ? WHERE id = ?", nowIso(), cart.id);
      const fresh = this.db.get<CartRow>("SELECT * FROM carts WHERE id = ?", cart.id)!;
      return wrapPricing(() => this.buildSnapshot(fresh));
    });
  }

  /**
   * Structural edits (qty down, line removal) can leave a fixed-amount discount larger than what it applies to.
   * Clamp those to the available amount so the cart stays valid; explicit discount inputs are rejected instead.
   */
  private clampDiscounts(cartId: number): void {
    const rows = this.items(cartId);
    let afterItems = 0;
    for (const r of rows) {
      const gross = r.unit_price * r.quantity;
      if (r.discount_type === "amount" && r.discount_value > gross) {
        this.db.run("UPDATE cart_items SET discount_value = ? WHERE id = ?", gross, r.id);
      } else if (r.discount_type === "percent") {
        afterItems += gross - Math.floor((gross * r.discount_value + 50) / 100);
      } else {
        afterItems += gross - (r.discount_type ? r.discount_value : 0);
      }
    }
    const cart = this.db.get<CartRow>("SELECT * FROM carts WHERE id = ?", cartId)!;
    if (cart.order_discount_type === "amount" && cart.order_discount_value > afterItems) {
      this.db.run("UPDATE carts SET order_discount_value = ? WHERE id = ?", afterItems, cartId);
    }
    if (rows.length === 0 && cart.order_discount_value !== 0) {
      this.db.run("UPDATE carts SET order_discount_type = NULL, order_discount_value = 0 WHERE id = ?", cartId);
    }
  }

  private nextPosition(cartId: number): number {
    return (this.db.get<{ m: number | null }>("SELECT MAX(position) AS m FROM cart_items WHERE cart_id = ?", cartId)?.m ?? 0) + 1;
  }

  addItem(input: AddItemInput): CartSnapshot {
    const quantity = input.quantity ?? 1;
    wrapPricing(() => assertQuantity(quantity));
    const product = this.catalog.productRow(input.productId);
    if (product.active !== 1) throw badRequest("비활성화된 상품입니다.");
    if (product.is_custom === 1) throw badRequest("기타 상품은 금액을 입력해 추가하세요.");
    // variantId null on a product with options is allowed and reported as "옵션 미지정".
    const variantId = input.variantId ?? null;
    if (variantId !== null) {
      const v = this.catalog.variantRow(variantId);
      if (v.product_id !== product.id) throw badRequest("옵션이 해당 상품에 속하지 않습니다.");
      if (v.active !== 1) throw badRequest("비활성화된 옵션입니다.");
    }
    const snap = snapshotFromCatalog(this.db, this.catalog, product.id, variantId);
    const unitPrice = snap.listPrice ?? product.price;

    return this.mutate((cart) => {
      const same = this.db.get<CartItemRow>(
        `SELECT * FROM cart_items WHERE cart_id = ? AND is_custom = 0 AND product_id = ? AND variant_id IS ?
           AND unit_price = ? AND discount_type IS NULL ORDER BY position DESC LIMIT 1`,
        cart.id,
        product.id,
        variantId,
        unitPrice,
      );
      if (same) {
        const next = same.quantity + quantity;
        wrapPricing(() => assertQuantity(next));
        this.db.run("UPDATE cart_items SET quantity = ? WHERE id = ?", next, same.id);
        return;
      }
      this.db.run(
        `INSERT INTO cart_items (cart_id, product_id, variant_id, is_custom, name, unit_price, quantity, position, created_at)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        cart.id,
        product.id,
        variantId,
        snap.productName,
        unitPrice,
        quantity,
        this.nextPosition(cart.id),
        nowIso(),
      );
    });
  }

  addCustom(input: AddCustomInput): CartSnapshot {
    const quantity = input.quantity ?? 1;
    wrapPricing(() => {
      assertWon(input.unitPrice, "판매 단가", MAX_UNIT_PRICE);
      assertQuantity(quantity);
    });
    const name = (input.name ?? "").trim().slice(0, 60) || "기타";
    const memo = (input.memo ?? "").trim().slice(0, 200);
    const customId = this.catalog.customProductId();
    return this.mutate((cart) => {
      this.db.run(
        `INSERT INTO cart_items (cart_id, product_id, variant_id, is_custom, name, custom_memo, unit_price, quantity, position, created_at)
         VALUES (?, ?, NULL, 1, ?, ?, ?, ?, ?, ?)`,
        cart.id,
        customId,
        name,
        memo,
        input.unitPrice,
        quantity,
        this.nextPosition(cart.id),
        nowIso(),
      );
    });
  }

  private line(cartId: number, lineId: number): CartItemRow {
    const row = this.db.get<CartItemRow>("SELECT * FROM cart_items WHERE id = ? AND cart_id = ?", lineId, cartId);
    if (!row) throw notFound("장바구니 항목을 찾을 수 없습니다. 화면을 새로고침하세요.");
    return row;
  }

  updateLine(lineId: number, input: UpdateLineInput): CartSnapshot {
    return this.mutate((cart) => {
      const row = this.line(cart.id, lineId);
      const next = { ...row };
      if (input.quantity !== undefined) {
        wrapPricing(() => assertQuantity(input.quantity!));
        next.quantity = input.quantity;
      }
      if (input.variantId !== undefined && row.is_custom === 0 && row.product_id !== null) {
        const newVariant = input.variantId;
        if (newVariant !== null) {
          const v = this.catalog.variantRow(newVariant);
          if (v.product_id !== row.product_id) throw badRequest("옵션이 해당 상품에 속하지 않습니다.");
          if (v.active !== 1) throw badRequest("비활성화된 옵션입니다.");
        }
        const oldList = snapshotFromCatalog(this.db, this.catalog, row.product_id, row.variant_id).listPrice;
        const newList = snapshotFromCatalog(this.db, this.catalog, row.product_id, newVariant).listPrice;
        next.variant_id = newVariant;
        // Follow the new option's price only if the seller had not overridden the old one.
        if (input.unitPrice === undefined && row.unit_price === oldList && newList !== null) next.unit_price = newList;
      }
      if (input.unitPrice !== undefined) {
        wrapPricing(() => assertWon(input.unitPrice!, "판매 단가", MAX_UNIT_PRICE));
        next.unit_price = input.unitPrice;
      }
      if (input.discount !== undefined) {
        const d = validateDiscount(input.discount);
        if (d?.type === "amount" && d.value > next.unit_price * next.quantity) {
          throw badRequest("할인 금액이 상품 금액을 초과합니다.");
        }
        next.discount_type = d?.type ?? null;
        next.discount_value = d?.value ?? 0;
      }
      if (row.is_custom === 1) {
        if (input.name !== undefined) next.name = input.name.trim().slice(0, 60) || "기타";
        if (input.customMemo !== undefined) next.custom_memo = input.customMemo.trim().slice(0, 200);
      }
      this.db.run(
        `UPDATE cart_items SET quantity = ?, variant_id = ?, unit_price = ?, discount_type = ?, discount_value = ?,
           name = ?, custom_memo = ? WHERE id = ?`,
        next.quantity,
        next.variant_id,
        next.unit_price,
        next.discount_type,
        next.discount_value,
        next.name,
        next.custom_memo,
        row.id,
      );
    });
  }

  removeLine(lineId: number): CartSnapshot {
    return this.mutate((cart) => {
      this.line(cart.id, lineId);
      this.db.run("DELETE FROM cart_items WHERE id = ?", lineId);
    });
  }

  clear(): CartSnapshot {
    return this.mutate((cart) => {
      this.db.run("DELETE FROM cart_items WHERE cart_id = ?", cart.id);
      this.db.run(
        `UPDATE carts SET order_discount_type = NULL, order_discount_value = 0, cash_received = NULL, memo = '',
           payment_method = ? WHERE id = ?`,
        this.settings.get("seller").defaultPaymentMethod,
        cart.id,
      );
    });
  }

  update(input: UpdateCartInput): CartSnapshot {
    return this.mutate((cart) => {
      if (input.paymentMethod !== undefined) {
        if (input.paymentMethod !== null && input.paymentMethod !== "cash" && input.paymentMethod !== "transfer") {
          throw badRequest("결제수단이 올바르지 않습니다.");
        }
        this.db.run("UPDATE carts SET payment_method = ? WHERE id = ?", input.paymentMethod, cart.id);
        if (input.paymentMethod !== "cash") this.db.run("UPDATE carts SET cash_received = NULL WHERE id = ?", cart.id);
      }
      if (input.cashReceived !== undefined) {
        if (input.cashReceived !== null) wrapPricing(() => assertWon(input.cashReceived!, "받은 금액"));
        this.db.run("UPDATE carts SET cash_received = ? WHERE id = ?", input.cashReceived, cart.id);
      }
      if (input.orderDiscount !== undefined) {
        const d = validateDiscount(input.orderDiscount);
        if (d?.type === "amount") {
          const current = this.buildSnapshot(cart);
          const afterItems = current.subtotal - current.itemDiscountTotal;
          if (d.value > afterItems) throw badRequest("할인 금액이 결제 금액을 초과합니다.");
        }
        this.db.run(
          "UPDATE carts SET order_discount_type = ?, order_discount_value = ? WHERE id = ?",
          d?.type ?? null,
          d?.value ?? 0,
          cart.id,
        );
      }
      if (input.memo !== undefined) {
        this.db.run("UPDATE carts SET memo = ? WHERE id = ?", input.memo.trim().slice(0, 500), cart.id);
      }
    });
  }

  // ─────────── Held carts (미완료 주문 임시 저장) ───────────

  held(): HeldCart[] {
    const carts = this.db.all<CartRow>("SELECT * FROM carts WHERE status = 'held' ORDER BY held_at DESC");
    return carts.map((c) => {
      const snap = this.buildSnapshot(c);
      return {
        id: c.id,
        label: c.hold_label ?? "",
        total: snap.total,
        quantityTotal: snap.quantityTotal,
        lineCount: snap.lines.length,
        heldAt: c.held_at ?? c.updated_at,
        preview: snap.lines
          .slice(0, 3)
          .map((l) => `${l.name}${l.variantName ? `(${l.variantName})` : ""}×${l.quantity}`)
          .join(", "),
      };
    });
  }

  hold(label: string): CartSnapshot {
    return this.db.tx(() => {
      const cart = this.activeRow();
      if (this.items(cart.id).length === 0) throw badRequest("보관할 상품이 없습니다.");
      const now = nowIso();
      this.db.run(
        "UPDATE carts SET status = 'held', hold_label = ?, held_at = ?, updated_at = ? WHERE id = ?",
        label.trim().slice(0, 40),
        now,
        now,
        cart.id,
      );
      return this.buildSnapshot(this.activeRow());
    });
  }

  resume(heldId: number): CartSnapshot {
    return this.db.tx(() => {
      const target = this.db.get<CartRow>("SELECT * FROM carts WHERE id = ? AND status = 'held'", heldId);
      if (!target) throw notFound("보관된 주문을 찾을 수 없습니다.");
      const current = this.activeRow();
      const now = nowIso();
      if (this.items(current.id).length > 0) {
        this.db.run(
          "UPDATE carts SET status = 'held', hold_label = COALESCE(hold_label, ''), held_at = ?, updated_at = ? WHERE id = ?",
          now,
          now,
          current.id,
        );
      } else {
        this.db.run("UPDATE carts SET status = 'discarded', closed_at = ? WHERE id = ?", now, current.id);
      }
      this.db.run(
        "UPDATE carts SET status = 'active', held_at = NULL, version = version + 1, updated_at = ? WHERE id = ?",
        now,
        heldId,
      );
      return wrapPricing(() => this.buildSnapshot(this.activeRow()));
    });
  }

  discardHeld(heldId: number): void {
    const r = this.db.run("UPDATE carts SET status = 'discarded', closed_at = ? WHERE id = ? AND status = 'held'", nowIso(), heldId);
    if (r.changes === 0) throw notFound("보관된 주문을 찾을 수 없습니다.");
  }

  // ─────────── Checkout helpers ───────────

  /** Server-side pricing of the active cart for checkout; throws if the client's view is stale. */
  priceForCheckout(cartId: number, cartVersion: number) {
    const cart = this.activeRow();
    if (cart.id !== cartId) throw conflict("CART_CHANGED", "장바구니가 변경되었습니다. 화면을 확인한 뒤 다시 시도하세요.");
    if (cart.version !== cartVersion) {
      throw conflict("CART_VERSION_MISMATCH", "장바구니가 방금 변경되었습니다. 금액을 다시 확인하세요.", {
        currentVersion: cart.version,
      });
    }
    const resolved = this.resolveLines(this.items(cart.id));
    if (resolved.length === 0) throw badRequest("장바구니가 비어 있습니다.");
    const orderDiscount = toDiscount(cart.order_discount_type, cart.order_discount_value);
    const pricing = wrapPricing(() =>
      priceOrder(
        resolved.map(({ row }) => ({
          unitPrice: row.unit_price,
          quantity: row.quantity,
          discount: toDiscount(row.discount_type, row.discount_value),
        })),
        orderDiscount,
      ),
    );
    return { cart, resolved, orderDiscount, pricing };
  }

  /** Closes the checked-out cart and opens a fresh one in the same transaction as the order insert. */
  closeAfterCheckout(cartId: number): void {
    const now = nowIso();
    this.db.run("UPDATE carts SET status = 'checked_out', closed_at = ?, updated_at = ? WHERE id = ?", now, now, cartId);
    this.activeRow();
  }

  appendLinesFromOrder(
    lines: { productId: number | null; variantId: number | null; isCustom: boolean; name: string; memo: string; unitPrice: number; quantity: number }[],
  ): CartSnapshot {
    return this.mutate((cart) => {
      for (const l of lines) {
        let unitPrice = l.unitPrice;
        let name = l.name;
        if (!l.isCustom && l.productId !== null) {
          const p = this.db.get<{ active: number }>("SELECT active FROM products WHERE id = ?", l.productId);
          if (!p || p.active !== 1) continue;
          const snap = snapshotFromCatalog(this.db, this.catalog, l.productId, l.variantId);
          unitPrice = snap.listPrice ?? unitPrice;
          name = snap.productName;
        }
        this.db.run(
          `INSERT INTO cart_items (cart_id, product_id, variant_id, is_custom, name, custom_memo, unit_price, quantity, position, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          cart.id,
          l.isCustom ? this.catalog.customProductId() : l.productId,
          l.isCustom ? null : l.variantId,
          l.isCustom ? 1 : 0,
          name,
          l.isCustom ? l.memo : "",
          unitPrice,
          l.quantity,
          this.nextPosition(cart.id),
          nowIso(),
        );
      }
    });
  }
}
