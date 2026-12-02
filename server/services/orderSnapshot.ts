import type { Db } from "../db/database.ts";
import type { Discount, DiscountType } from "../../shared/money.ts";
import { badRequest } from "../util.ts";
import type { CatalogService } from "./catalog.ts";

/** Everything an order line freezes at sale time so later catalog edits never rewrite history. */
export interface LineSnapshot {
  productId: number | null;
  variantId: number | null;
  isCustom: boolean;
  productCode: string | null;
  productName: string;
  variantName: string | null;
  categoryName: string | null;
  customMemo: string;
  unitLabel: string;
  piecesPerUnit: number;
  pieceLabel: string;
  listPrice: number | null;
}

export function toDiscount(type: string | null, value: number): Discount | null {
  if (!type || value === 0) return null;
  return { type: type as DiscountType, value };
}

export function snapshotFromCatalog(
  db: Db,
  catalog: CatalogService,
  productId: number,
  variantId: number | null,
): LineSnapshot {
  const p = catalog.productRow(productId);
  if (p.is_custom === 1) throw badRequest("기타 상품은 직접 입력 항목으로 추가해야 합니다.");
  let variantName: string | null = null;
  let listPrice = p.price;
  if (variantId !== null) {
    const v = catalog.variantRow(variantId);
    if (v.product_id !== productId) throw badRequest("옵션이 해당 상품에 속하지 않습니다.");
    variantName = v.name;
    listPrice = v.price ?? p.price;
  }
  const category = p.category_id
    ? (db.get<{ name: string }>("SELECT name FROM categories WHERE id = ?", p.category_id)?.name ?? null)
    : null;
  return {
    productId,
    variantId,
    isCustom: false,
    productCode: p.code,
    productName: p.name,
    variantName,
    categoryName: category,
    customMemo: "",
    unitLabel: p.unit_label,
    piecesPerUnit: p.pieces_per_unit,
    pieceLabel: p.piece_label,
    listPrice,
  };
}

export function customSnapshot(db: Db, catalog: CatalogService, name: string, memo: string): LineSnapshot {
  const customId = catalog.customProductId();
  const p = customId ? catalog.productRow(customId) : null;
  const category = p?.category_id
    ? (db.get<{ name: string }>("SELECT name FROM categories WHERE id = ?", p.category_id)?.name ?? null)
    : null;
  return {
    productId: customId,
    variantId: null,
    isCustom: true,
    productCode: p?.code ?? null,
    productName: name.trim() || "기타",
    variantName: null,
    categoryName: category,
    customMemo: memo.trim(),
    unitLabel: p?.unit_label ?? "개",
    piecesPerUnit: 1,
    pieceLabel: p?.piece_label ?? "개",
    listPrice: null,
  };
}

export interface PricedOrderLine extends LineSnapshot {
  unitPrice: number;
  quantity: number;
  discount: Discount | null;
  gross: number;
  itemDiscount: number;
  orderDiscountShare: number;
  net: number;
}

export function insertOrderItems(db: Db, orderId: number, lines: PricedOrderLine[]): void {
  lines.forEach((l, i) => {
    db.run(
      `INSERT INTO order_items (order_id, line_no, product_id, variant_id, is_custom, product_code, product_name, variant_name,
         category_name, custom_memo, unit_label, pieces_per_unit, piece_label, list_price, unit_price, quantity, gross,
         discount_type, discount_value, item_discount, order_discount_share, net)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      orderId,
      i + 1,
      l.productId,
      l.variantId,
      l.isCustom ? 1 : 0,
      l.productCode,
      l.productName,
      l.variantName,
      l.categoryName,
      l.customMemo,
      l.unitLabel,
      l.piecesPerUnit,
      l.pieceLabel,
      l.listPrice,
      l.unitPrice,
      l.quantity,
      l.gross,
      l.discount?.type ?? null,
      l.discount?.value ?? 0,
      l.itemDiscount,
      l.orderDiscountShare,
      l.net,
    );
  });
}
