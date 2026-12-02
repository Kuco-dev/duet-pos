import type { Db } from "./database.ts";
import { nowIso } from "../util.ts";

interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Append-only. Never edit a released migration; add a new one instead.
 * Discounts live on orders/order_items as snapshots (no separate discounts table) so they cannot drift.
 */
export const migrations: Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    sql: `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE auth_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  seed_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (length(code) BETWEEN 1 AND 10),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  price INTEGER NOT NULL CHECK (price >= 0 AND price <= 10000000),
  category_id INTEGER REFERENCES categories(id),
  image_path TEXT,
  unit_label TEXT NOT NULL DEFAULT '개',
  pieces_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (pieces_per_unit BETWEEN 1 AND 1000),
  piece_label TEXT NOT NULL DEFAULT '개',
  is_custom INTEGER NOT NULL DEFAULT 0 CHECK (is_custom IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  seed_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX products_single_custom ON products(is_custom) WHERE is_custom = 1;
CREATE INDEX products_sort ON products(sort_order, id);

CREATE TABLE product_variants (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  price INTEGER CHECK (price IS NULL OR (price >= 0 AND price <= 10000000)),
  image_path TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  seed_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX product_variants_product ON product_variants(product_id, sort_order);

CREATE TABLE carts (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('active', 'held', 'checked_out', 'discarded')),
  version INTEGER NOT NULL DEFAULT 1,
  payment_method TEXT CHECK (payment_method IN ('cash', 'transfer')),
  cash_received INTEGER CHECK (cash_received IS NULL OR (cash_received >= 0 AND cash_received <= 100000000)),
  order_discount_type TEXT CHECK (order_discount_type IN ('amount', 'percent')),
  order_discount_value INTEGER NOT NULL DEFAULT 0 CHECK (order_discount_value >= 0),
  memo TEXT NOT NULL DEFAULT '',
  hold_label TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  held_at TEXT,
  closed_at TEXT
);
CREATE UNIQUE INDEX carts_single_active ON carts(status) WHERE status = 'active';

CREATE TABLE cart_items (
  id INTEGER PRIMARY KEY,
  cart_id INTEGER NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id),
  variant_id INTEGER REFERENCES product_variants(id),
  is_custom INTEGER NOT NULL DEFAULT 0 CHECK (is_custom IN (0, 1)),
  name TEXT NOT NULL,
  custom_memo TEXT NOT NULL DEFAULT '',
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0 AND unit_price <= 10000000),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  discount_type TEXT CHECK (discount_type IN ('amount', 'percent')),
  discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX cart_items_cart ON cart_items(cart_id, position);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('completed', 'cancelled')),
  version INTEGER NOT NULL DEFAULT 1,
  revision_no INTEGER NOT NULL DEFAULT 1,
  cart_id INTEGER UNIQUE REFERENCES carts(id),
  cart_version INTEGER,
  idempotency_key TEXT UNIQUE,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'transfer')),
  subtotal INTEGER NOT NULL CHECK (subtotal >= 0),
  item_discount_total INTEGER NOT NULL CHECK (item_discount_total >= 0),
  order_discount_type TEXT CHECK (order_discount_type IN ('amount', 'percent')),
  order_discount_value INTEGER NOT NULL DEFAULT 0 CHECK (order_discount_value >= 0),
  order_discount INTEGER NOT NULL CHECK (order_discount >= 0),
  discount_total INTEGER NOT NULL CHECK (discount_total >= 0),
  total INTEGER NOT NULL CHECK (total >= 0 AND total <= 100000000),
  quantity_total INTEGER NOT NULL CHECK (quantity_total >= 0),
  refunded_total INTEGER NOT NULL DEFAULT 0 CHECK (refunded_total >= 0 AND refunded_total <= total),
  refunded_quantity INTEGER NOT NULL DEFAULT 0 CHECK (refunded_quantity >= 0 AND refunded_quantity <= quantity_total),
  cash_received INTEGER,
  change_given INTEGER,
  memo TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  cancelled_at TEXT,
  cancel_reason TEXT,
  CHECK (subtotal - discount_total = total),
  CHECK (item_discount_total + order_discount = discount_total)
);
CREATE INDEX orders_created ON orders(created_at);
CREATE INDEX orders_status ON orders(status, created_at);

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  line_no INTEGER NOT NULL,
  product_id INTEGER REFERENCES products(id),
  variant_id INTEGER REFERENCES product_variants(id),
  is_custom INTEGER NOT NULL DEFAULT 0 CHECK (is_custom IN (0, 1)),
  product_code TEXT,
  product_name TEXT NOT NULL,
  variant_name TEXT,
  category_name TEXT,
  custom_memo TEXT NOT NULL DEFAULT '',
  unit_label TEXT NOT NULL,
  pieces_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (pieces_per_unit >= 1),
  piece_label TEXT NOT NULL,
  list_price INTEGER,
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  gross INTEGER NOT NULL,
  discount_type TEXT CHECK (discount_type IN ('amount', 'percent')),
  discount_value INTEGER NOT NULL DEFAULT 0,
  item_discount INTEGER NOT NULL CHECK (item_discount >= 0),
  order_discount_share INTEGER NOT NULL CHECK (order_discount_share >= 0),
  net INTEGER NOT NULL CHECK (net >= 0),
  refunded_quantity INTEGER NOT NULL DEFAULT 0 CHECK (refunded_quantity >= 0 AND refunded_quantity <= quantity),
  refunded_amount INTEGER NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0 AND refunded_amount <= net),
  CHECK (gross = unit_price * quantity),
  CHECK (net = gross - item_discount - order_discount_share),
  UNIQUE (order_id, line_no)
);
CREATE INDEX order_items_order ON order_items(order_id);
CREATE INDEX order_items_product ON order_items(product_id, variant_id);

CREATE TABLE order_revisions (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  revision_no INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('original', 'edit', 'payment_method')),
  reason TEXT NOT NULL DEFAULT '',
  before_total INTEGER,
  after_total INTEGER NOT NULL,
  diff INTEGER NOT NULL DEFAULT 0,
  settlement TEXT NOT NULL DEFAULT 'none' CHECK (settlement IN ('none', 'correction', 'actual', 'unsettled')),
  settlement_method TEXT CHECK (settlement_method IN ('cash', 'transfer')),
  snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (order_id, revision_no)
);

CREATE TABLE payment_adjustments (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL CHECK (kind IN ('method_correction', 'amount_correction', 'void')),
  reason TEXT NOT NULL DEFAULT '',
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  revision_id INTEGER REFERENCES order_revisions(id),
  created_at TEXT NOT NULL
);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  method TEXT NOT NULL CHECK (method IN ('cash', 'transfer')),
  amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= 100000000),
  source TEXT NOT NULL CHECK (source IN ('checkout', 'revision', 'refund', 'cancel', 'correction', 'manual')),
  ref_id INTEGER,
  adjustment_id INTEGER REFERENCES payment_adjustments(id),
  occurred_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  voided_at TEXT,
  voided_by INTEGER REFERENCES payment_adjustments(id),
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX payments_order ON payments(order_id);
CREATE INDEX payments_occurred ON payments(occurred_at);

CREATE TABLE refunds (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL CHECK (kind IN ('partial', 'full')),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  reason TEXT NOT NULL DEFAULT '',
  return_method TEXT NOT NULL CHECK (return_method IN ('cash', 'transfer', 'none')),
  payment_id INTEGER REFERENCES payments(id),
  created_at TEXT NOT NULL
);
CREATE INDEX refunds_order ON refunds(order_id);

CREATE TABLE refund_items (
  id INTEGER PRIMARY KEY,
  refund_id INTEGER NOT NULL REFERENCES refunds(id),
  order_item_id INTEGER NOT NULL REFERENCES order_items(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  amount INTEGER NOT NULL CHECK (amount >= 0)
);
CREATE INDEX refund_items_refund ON refund_items(refund_id);
CREATE INDEX refund_items_item ON refund_items(order_item_id);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  reason TEXT NOT NULL DEFAULT '',
  device_id TEXT
);
CREATE INDEX audit_logs_entity ON audit_logs(entity, entity_id);
CREATE INDEX audit_logs_at ON audit_logs(at);

CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_label TEXT NOT NULL,
  ip TEXT,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  locked_at TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE display_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  device_label TEXT NOT NULL,
  ip TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);
`,
  },
];

export const LATEST_SCHEMA_VERSION = migrations[migrations.length - 1].version;

export function currentSchemaVersion(db: Db): number {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
  );
  return db.get<{ v: number | null }>("SELECT MAX(version) AS v FROM schema_migrations")?.v ?? 0;
}

export function migrate(db: Db): number[] {
  const current = currentSchemaVersion(db);
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `데이터베이스 스키마(v${current})가 프로그램(v${LATEST_SCHEMA_VERSION})보다 최신입니다. 최신 버전의 프로그램을 사용하세요.`,
    );
  }
  const applied: number[] = [];
  for (const m of migrations) {
    if (m.version <= current) continue;
    db.tx(() => {
      db.exec(m.sql);
      db.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)", m.version, m.name, nowIso());
    });
    applied.push(m.version);
  }
  return applied;
}
