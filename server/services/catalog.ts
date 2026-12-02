import { z } from "zod";
import type { Db } from "../db/database.ts";
import { bool } from "../db/database.ts";
import type { Catalog, Category, Product, Variant } from "../../shared/types.ts";
import { MAX_UNIT_PRICE } from "../../shared/money.ts";
import { badRequest, conflict, notFound, nowIso } from "../util.ts";
import { mediaUrl } from "./media.ts";
import { writeAudit } from "./audit.ts";

interface ProductRow {
  id: number;
  code: string;
  name: string;
  price: number;
  category_id: number | null;
  image_path: string | null;
  unit_label: string;
  pieces_per_unit: number;
  piece_label: string;
  is_custom: number;
  sort_order: number;
  active: number;
  updated_at: string;
}

interface VariantRow {
  id: number;
  product_id: number;
  name: string;
  price: number | null;
  image_path: string | null;
  sort_order: number;
  active: number;
  updated_at: string;
}

const price = z.number().int().min(0).max(MAX_UNIT_PRICE);
const name = (max: number) => z.string().trim().min(1, "이름을 입력하세요.").max(max);

export const productInput = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z-]{1,10}$/, "상품 번호는 영문·숫자 1~10자여야 합니다."),
  name: name(100),
  price,
  categoryId: z.number().int().nullable(),
  unitLabel: name(10),
  piecesPerUnit: z.number().int().min(1).max(1000),
  pieceLabel: name(10),
  active: z.boolean(),
});

export const variantInput = z.object({
  name: name(60),
  price: price.nullable(),
  active: z.boolean(),
});

export const categoryInput = z.object({
  name: name(40),
  active: z.boolean(),
});

function toVariant(r: VariantRow): Variant {
  return {
    id: r.id,
    productId: r.product_id,
    name: r.name,
    price: r.price,
    imageUrl: mediaUrl(r.image_path, r.updated_at),
    sortOrder: r.sort_order,
    active: r.active === 1,
  };
}

export class CatalogService {
  private db: Db;
  private onChange: () => void;

  constructor(db: Db, onChange: () => void) {
    this.db = db;
    this.onChange = onChange;
  }

  categories(): Category[] {
    return this.db
      .all<{ id: number; name: string; sort_order: number; active: number }>(
        "SELECT id, name, sort_order, active FROM categories ORDER BY sort_order, id",
      )
      .map((c) => ({ id: c.id, name: c.name, sortOrder: c.sort_order, active: c.active === 1 }));
  }

  catalog(): Catalog {
    const variants = this.db.all<VariantRow>("SELECT * FROM product_variants ORDER BY sort_order, id");
    const byProduct = new Map<number, Variant[]>();
    for (const v of variants) {
      const list = byProduct.get(v.product_id) ?? [];
      list.push(toVariant(v));
      byProduct.set(v.product_id, list);
    }
    const products = this.db
      .all<ProductRow>("SELECT * FROM products ORDER BY sort_order, id")
      .map((p) => this.toProduct(p, byProduct.get(p.id) ?? []));
    return { categories: this.categories(), products };
  }

  private toProduct(p: ProductRow, variants: Variant[]): Product {
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      price: p.price,
      categoryId: p.category_id,
      imageUrl: mediaUrl(p.image_path, p.updated_at),
      unitLabel: p.unit_label,
      piecesPerUnit: p.pieces_per_unit,
      pieceLabel: p.piece_label,
      isCustom: p.is_custom === 1,
      sortOrder: p.sort_order,
      active: p.active === 1,
      variants,
    };
  }

  // Ids arrive from request bodies; anything that is not an integer cannot be bound to the query.
  productRow(id: number): ProductRow {
    const row = Number.isSafeInteger(id) ? this.db.get<ProductRow>("SELECT * FROM products WHERE id = ?", id) : undefined;
    if (!row) throw notFound("상품을 찾을 수 없습니다.");
    return row;
  }

  variantRow(id: number): VariantRow {
    const row = Number.isSafeInteger(id) ? this.db.get<VariantRow>("SELECT * FROM product_variants WHERE id = ?", id) : undefined;
    if (!row) throw notFound("옵션을 찾을 수 없습니다.");
    return row;
  }

  product(id: number): Product {
    const row = this.productRow(id);
    const variants = this.db
      .all<VariantRow>("SELECT * FROM product_variants WHERE product_id = ? ORDER BY sort_order, id", id)
      .map(toVariant);
    return this.toProduct(row, variants);
  }

  customProductId(): number | null {
    return this.db.get<{ id: number }>("SELECT id FROM products WHERE is_custom = 1")?.id ?? null;
  }

  private assertCategory(categoryId: number | null): void {
    if (categoryId !== null && !this.db.get("SELECT 1 FROM categories WHERE id = ?", categoryId)) {
      throw badRequest("존재하지 않는 카테고리입니다.");
    }
  }

  private assertCodeFree(code: string, exceptId?: number): void {
    const row = this.db.get<{ id: number }>("SELECT id FROM products WHERE code = ?", code);
    if (row && row.id !== exceptId) throw conflict("DUPLICATE_CODE", `상품 번호 ${code}은(는) 이미 사용 중입니다.`);
  }

  createProduct(input: unknown, deviceId: string | null): Product {
    const data = productInput.parse(input);
    this.assertCategory(data.categoryId);
    this.assertCodeFree(data.code);
    const now = nowIso();
    const id = this.db.tx(() => {
      const maxSort = this.db.get<{ m: number | null }>("SELECT MAX(sort_order) AS m FROM products WHERE is_custom = 0")?.m ?? 0;
      const r = this.db.run(
        `INSERT INTO products (code, name, price, category_id, unit_label, pieces_per_unit, piece_label, sort_order, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        data.code,
        data.name,
        data.price,
        data.categoryId,
        data.unitLabel,
        data.piecesPerUnit,
        data.pieceLabel,
        maxSort + 10,
        bool(data.active),
        now,
        now,
      );
      writeAudit(this.db, { action: "product.create", entity: "product", entityId: r.lastInsertRowid, after: data, deviceId });
      return r.lastInsertRowid;
    });
    this.onChange();
    return this.product(id);
  }

  updateProduct(id: number, input: unknown, deviceId: string | null): Product {
    const before = this.productRow(id);
    const data = productInput.partial().parse(input);
    if (before.is_custom === 1 && data.price !== undefined && data.price !== 0) {
      throw badRequest("기타 상품의 가격은 판매 시 직접 입력합니다.");
    }
    if (data.categoryId !== undefined) this.assertCategory(data.categoryId);
    if (data.code !== undefined) this.assertCodeFree(data.code, id);
    const merged = {
      code: data.code ?? before.code,
      name: data.name ?? before.name,
      price: data.price ?? before.price,
      category_id: data.categoryId !== undefined ? data.categoryId : before.category_id,
      unit_label: data.unitLabel ?? before.unit_label,
      pieces_per_unit: data.piecesPerUnit ?? before.pieces_per_unit,
      piece_label: data.pieceLabel ?? before.piece_label,
      active: data.active !== undefined ? bool(data.active) : before.active,
    };
    this.db.tx(() => {
      this.db.run(
        `UPDATE products SET code = ?, name = ?, price = ?, category_id = ?, unit_label = ?, pieces_per_unit = ?,
           piece_label = ?, active = ?, updated_at = ? WHERE id = ?`,
        merged.code,
        merged.name,
        merged.price,
        merged.category_id,
        merged.unit_label,
        merged.pieces_per_unit,
        merged.piece_label,
        merged.active,
        nowIso(),
        id,
      );
      writeAudit(this.db, { action: "product.update", entity: "product", entityId: id, before, after: merged, deviceId });
    });
    this.onChange();
    return this.product(id);
  }

  setProductImage(id: number, rel: string | null, deviceId: string | null): Product {
    const before = this.productRow(id);
    this.db.tx(() => {
      this.db.run("UPDATE products SET image_path = ?, updated_at = ? WHERE id = ?", rel, nowIso(), id);
      writeAudit(this.db, {
        action: "product.image",
        entity: "product",
        entityId: id,
        before: before.image_path,
        after: rel,
        deviceId,
      });
    });
    this.onChange();
    return this.product(id);
  }

  reorderProducts(ids: number[], deviceId: string | null): void {
    const existing = new Set(this.db.all<{ id: number }>("SELECT id FROM products").map((r) => r.id));
    if (ids.length !== existing.size || !ids.every((id) => existing.has(id))) {
      throw badRequest("전체 상품 순서를 전달해야 합니다.");
    }
    this.db.tx(() => {
      ids.forEach((id, i) => this.db.run("UPDATE products SET sort_order = ? WHERE id = ?", (i + 1) * 10, id));
      writeAudit(this.db, { action: "product.reorder", entity: "product", after: ids, deviceId });
    });
    this.onChange();
  }

  createVariant(productId: number, input: unknown, deviceId: string | null): Product {
    const product = this.productRow(productId);
    if (product.is_custom === 1) throw badRequest("기타 상품에는 옵션을 추가할 수 없습니다.");
    const data = variantInput.parse(input);
    const now = nowIso();
    this.db.tx(() => {
      const maxSort =
        this.db.get<{ m: number | null }>("SELECT MAX(sort_order) AS m FROM product_variants WHERE product_id = ?", productId)?.m ?? 0;
      const r = this.db.run(
        `INSERT INTO product_variants (product_id, name, price, sort_order, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        productId,
        data.name,
        data.price,
        maxSort + 10,
        bool(data.active),
        now,
        now,
      );
      writeAudit(this.db, { action: "variant.create", entity: "variant", entityId: r.lastInsertRowid, after: { productId, ...data }, deviceId });
    });
    this.onChange();
    return this.product(productId);
  }

  updateVariant(id: number, input: unknown, deviceId: string | null): Product {
    const before = this.variantRow(id);
    const data = variantInput.partial().parse(input);
    const merged = {
      name: data.name ?? before.name,
      price: data.price !== undefined ? data.price : before.price,
      active: data.active !== undefined ? bool(data.active) : before.active,
    };
    this.db.tx(() => {
      this.db.run(
        "UPDATE product_variants SET name = ?, price = ?, active = ?, updated_at = ? WHERE id = ?",
        merged.name,
        merged.price,
        merged.active,
        nowIso(),
        id,
      );
      writeAudit(this.db, { action: "variant.update", entity: "variant", entityId: id, before, after: merged, deviceId });
    });
    this.onChange();
    return this.product(before.product_id);
  }

  setVariantImage(id: number, rel: string | null, deviceId: string | null): Product {
    const before = this.variantRow(id);
    this.db.tx(() => {
      this.db.run("UPDATE product_variants SET image_path = ?, updated_at = ? WHERE id = ?", rel, nowIso(), id);
      writeAudit(this.db, { action: "variant.image", entity: "variant", entityId: id, before: before.image_path, after: rel, deviceId });
    });
    this.onChange();
    return this.product(before.product_id);
  }

  reorderVariants(productId: number, ids: number[], deviceId: string | null): Product {
    const existing = new Set(
      this.db.all<{ id: number }>("SELECT id FROM product_variants WHERE product_id = ?", productId).map((r) => r.id),
    );
    if (ids.length !== existing.size || !ids.every((id) => existing.has(id))) {
      throw badRequest("해당 상품의 전체 옵션 순서를 전달해야 합니다.");
    }
    this.db.tx(() => {
      ids.forEach((id, i) => this.db.run("UPDATE product_variants SET sort_order = ? WHERE id = ?", (i + 1) * 10, id));
      writeAudit(this.db, { action: "variant.reorder", entity: "product", entityId: productId, after: ids, deviceId });
    });
    this.onChange();
    return this.product(productId);
  }

  createCategory(input: unknown, deviceId: string | null): Category[] {
    const data = categoryInput.parse(input);
    const now = nowIso();
    this.db.tx(() => {
      const maxSort = this.db.get<{ m: number | null }>("SELECT MAX(sort_order) AS m FROM categories")?.m ?? 0;
      const r = this.db.run(
        "INSERT INTO categories (name, sort_order, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        data.name,
        maxSort + 10,
        bool(data.active),
        now,
        now,
      );
      writeAudit(this.db, { action: "category.create", entity: "category", entityId: r.lastInsertRowid, after: data, deviceId });
    });
    this.onChange();
    return this.categories();
  }

  updateCategory(id: number, input: unknown, deviceId: string | null): Category[] {
    const before = this.db.get<{ name: string; active: number }>("SELECT name, active FROM categories WHERE id = ?", id);
    if (!before) throw notFound("카테고리를 찾을 수 없습니다.");
    const data = categoryInput.partial().parse(input);
    const merged = { name: data.name ?? before.name, active: data.active !== undefined ? bool(data.active) : before.active };
    this.db.tx(() => {
      this.db.run("UPDATE categories SET name = ?, active = ?, updated_at = ? WHERE id = ?", merged.name, merged.active, nowIso(), id);
      writeAudit(this.db, { action: "category.update", entity: "category", entityId: id, before, after: merged, deviceId });
    });
    this.onChange();
    return this.categories();
  }
}
