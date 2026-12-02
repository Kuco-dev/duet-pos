import type { Db } from "./database.ts";
import { nowIso } from "../util.ts";

interface SeedVariant {
  key: string;
  name: string;
}

interface SeedProduct {
  key: string;
  code: string;
  name: string;
  price: number;
  category: string;
  unitLabel?: string;
  piecesPerUnit?: number;
  pieceLabel?: string;
  isCustom?: boolean;
  variants?: SeedVariant[];
}

const CATEGORIES = [
  { key: "apparel", name: "의류" },
  { key: "accessories", name: "잡화" },
  { key: "goods", name: "굿즈" },
  { key: "paper", name: "엽서·스티커" },
  { key: "custom", name: "기타" },
];

/** Sample catalog for the first run; rename, reprice or hide items in 상품 관리. */
export const SEED_PRODUCTS: SeedProduct[] = [
  {
    key: "p01",
    code: "01",
    name: "후드 집업",
    price: 140_000,
    category: "apparel",
    variants: [
      { key: "p01-navy", name: "네이비" },
      { key: "p01-gray", name: "그레이" },
      { key: "p01-ivory", name: "아이보리" },
    ],
  },
  {
    key: "p02",
    code: "02",
    name: "니트 머플러",
    price: 80_000,
    category: "apparel",
    variants: [
      { key: "p02-red", name: "빨강" },
      { key: "p02-cream", name: "크림" },
    ],
  },
  { key: "p03", code: "03", name: "일러스트 엽서", price: 1_000, category: "paper", unitLabel: "장", pieceLabel: "장" },
  { key: "p04", code: "04", name: "18cm 아크릴 스탠드", price: 20_000, category: "goods" },
  {
    key: "p05",
    code: "05",
    name: "가죽 카드지갑",
    price: 50_000,
    category: "accessories",
    variants: [
      { key: "p05-brown", name: "브라운" },
      { key: "p05-black", name: "블랙" },
      { key: "p05-wine", name: "와인" },
    ],
  },
  {
    key: "p06",
    code: "06",
    name: "캔버스 백팩",
    price: 60_000,
    category: "accessories",
    variants: [
      { key: "p06-khaki", name: "카키" },
      { key: "p06-black", name: "블랙" },
    ],
  },
  { key: "p07", code: "07", name: "볼캡 (블랙)", price: 40_000, category: "apparel" },
  { key: "p08", code: "08", name: "볼캡 (베이지)", price: 40_000, category: "apparel" },
  { key: "p09", code: "09", name: "버킷햇", price: 40_000, category: "apparel" },
  { key: "p10", code: "10", name: "크로스백", price: 50_000, category: "accessories" },
  { key: "p11", code: "11", name: "머그컵", price: 30_000, category: "goods" },
  { key: "p12", code: "12", name: "텀블러", price: 30_000, category: "goods" },
  {
    key: "p13",
    code: "13",
    name: "레터링 에코백",
    price: 20_000,
    category: "accessories",
    variants: [
      { key: "p13-hello-black", name: "Hello — 검정" },
      { key: "p13-hello-blue", name: "Hello — 파랑" },
      { key: "p13-thanks-black", name: "Thanks — 검정" },
      { key: "p13-thanks-blue", name: "Thanks — 파랑" },
    ],
  },
  { key: "p14", code: "14", name: "보드게임 카드", price: 30_000, category: "goods", unitLabel: "세트", pieceLabel: "세트" },
  {
    key: "p15",
    code: "15",
    name: "랜덤 뱃지 3종",
    price: 4_000,
    category: "goods",
    variants: [
      { key: "p15-d1", name: "디자인 1" },
      { key: "p15-d2", name: "디자인 2" },
      { key: "p15-d3", name: "디자인 3" },
    ],
  },
  {
    key: "p16",
    code: "16",
    name: "동물 조각 스티커",
    price: 1_000,
    category: "paper",
    variants: [
      { key: "p16-cat", name: "고양이" },
      { key: "p16-fox", name: "여우" },
      { key: "p16-rabbit", name: "토끼" },
    ],
  },
  { key: "p17", code: "17", name: "스탠딩 키링", price: 6_000, category: "goods" },
  { key: "p18", code: "18", name: "틴케이스", price: 8_000, category: "goods" },
  { key: "p19", code: "19", name: "캐릭터 스티커", price: 2_000, category: "paper", unitLabel: "장", pieceLabel: "장" },
  {
    key: "p20",
    code: "20",
    name: "데코 스티커 (2장)",
    price: 1_000,
    category: "paper",
    unitLabel: "세트",
    piecesPerUnit: 2,
    pieceLabel: "장",
  },
  { key: "p21", code: "21", name: "기타", price: 0, category: "custom", isCustom: true },
];

/**
 * Inserts seed rows that do not exist yet (matched by seed_key). Never updates or deletes,
 * so re-running after edits or upgrades keeps the operator's changes and sales intact.
 */
export function seedCatalog(db: Db): { inserted: number } {
  let inserted = 0;
  const now = nowIso();
  db.tx(() => {
    const catIds = new Map<string, number>();
    CATEGORIES.forEach((c, i) => {
      const existing = db.get<{ id: number }>("SELECT id FROM categories WHERE seed_key = ?", c.key);
      if (existing) {
        catIds.set(c.key, existing.id);
        return;
      }
      const r = db.run(
        "INSERT INTO categories (name, sort_order, seed_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        c.name,
        (i + 1) * 10,
        c.key,
        now,
        now,
      );
      catIds.set(c.key, r.lastInsertRowid);
      inserted++;
    });

    SEED_PRODUCTS.forEach((p, i) => {
      let productId = db.get<{ id: number }>("SELECT id FROM products WHERE seed_key = ?", p.key)?.id;
      if (productId === undefined) {
        if (db.get("SELECT 1 FROM products WHERE code = ?", p.code)) return;
        if (p.isCustom && db.get("SELECT 1 FROM products WHERE is_custom = 1")) return;
        const r = db.run(
          `INSERT INTO products (code, name, price, category_id, image_path, unit_label, pieces_per_unit, piece_label,
             is_custom, sort_order, seed_key, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
          p.code,
          p.name,
          p.price,
          catIds.get(p.category) ?? null,
          p.unitLabel ?? "개",
          p.piecesPerUnit ?? 1,
          p.pieceLabel ?? p.unitLabel ?? "개",
          p.isCustom ? 1 : 0,
          (i + 1) * 10,
          p.key,
          now,
          now,
        );
        productId = r.lastInsertRowid;
        inserted++;
      }
      p.variants?.forEach((v, vi) => {
        if (db.get("SELECT 1 FROM product_variants WHERE seed_key = ?", v.key)) return;
        db.run(
          `INSERT INTO product_variants (product_id, name, image_path, sort_order, seed_key, created_at, updated_at)
           VALUES (?, ?, NULL, ?, ?, ?, ?)`,
          productId,
          v.name,
          (vi + 1) * 10,
          v.key,
          now,
          now,
        );
        inserted++;
      });
    });
  });
  return { inserted };
}
