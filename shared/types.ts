import type { Discount } from "./money.ts";

export type { Discount, DiscountType } from "./money.ts";

export type PaymentMethod = "cash" | "transfer";
export type ThemeMode = "system" | "light" | "dark";

// ───────────────────────── Settings ─────────────────────────

export interface BoothSettings {
  boothName: string;
  eventName: string;
  logoPath: string | null;
  timeZone: string;
}

export interface SellerSettings {
  theme: ThemeMode;
  showImages: boolean;
  defaultPaymentMethod: PaymentMethod | null;
  /** Ask for confirmation in a modal before recording a sale. */
  confirmCheckout: boolean;
  shortcutsEnabled: boolean;
}

export interface AccountSettings {
  bankLabel: string;
  tossBank: string;
  accountNo: string;
  holder: string;
  tossQrEnabled: boolean;
  includeAmount: boolean;
  testAmount: number;
  /** Uploaded KakaoPay remittance QR image (set only through the upload API). */
  kakaoPayQrPath: string | null;
  kakaoPayQrLink: string | null;
}

export interface BankMapEntry {
  label: string;
  tossBank: string;
}

export type DisplayTransitionMode = "timer" | "next_order" | "either";

export interface DisplaySettings {
  theme: "light" | "dark";
  bgColor: string;
  accentColor: string;
  showImages: boolean;
  welcomeText: string;
  thanksText: string;
  thanksAnimation: boolean;
  transitionMode: DisplayTransitionMode;
  autoResetSeconds: number;
  showAccountInfo: boolean;
  showTossQr: boolean;
  showKakaoPayQr: boolean;
}

export interface SecuritySettings {
  autoLockMinutes: number;
  lanEnabled: boolean;
}

export interface BackupSettings {
  autoBackupMinutes: number;
  keepCount: number;
}

export interface CashboxSettings {
  openingFloat: number;
  countedCash: number | null;
}

export interface AllSettings {
  booth: BoothSettings;
  seller: SellerSettings;
  account: AccountSettings;
  bankMap: BankMapEntry[];
  display: DisplaySettings;
  security: SecuritySettings;
  backup: BackupSettings;
  cashbox: CashboxSettings;
}

export type SettingsGroup = keyof AllSettings;

// ───────────────────────── Auth ─────────────────────────

export interface AuthStatus {
  pinConfigured: boolean;
  /** PIN setup is only allowed from the laptop itself (loopback). */
  canSetup: boolean;
  authenticated: boolean;
  locked: boolean;
  csrfToken: string | null;
  sessionId: string | null;
  deviceLabel: string | null;
  autoLockMinutes: number;
  /** Seconds until the next login attempt is allowed (rate limit). */
  retryAfter: number;
}

export interface ControlStatus {
  controllerSessionId: string | null;
  controllerLabel: string | null;
  isController: boolean;
}

// ───────────────────────── Catalog ─────────────────────────

export interface Category {
  id: number;
  name: string;
  sortOrder: number;
  active: boolean;
}

export interface Variant {
  id: number;
  productId: number;
  name: string;
  /** null → inherits product price */
  price: number | null;
  imageUrl: string | null;
  sortOrder: number;
  active: boolean;
}

export interface Product {
  id: number;
  code: string;
  name: string;
  price: number;
  categoryId: number | null;
  imageUrl: string | null;
  unitLabel: string;
  piecesPerUnit: number;
  pieceLabel: string;
  isCustom: boolean;
  sortOrder: number;
  active: boolean;
  variants: Variant[];
}

export interface Catalog {
  categories: Category[];
  products: Product[];
}

// ───────────────────────── Cart ─────────────────────────

export interface CartLine {
  id: number;
  productId: number | null;
  variantId: number | null;
  isCustom: boolean;
  code: string | null;
  name: string;
  variantName: string | null;
  customMemo: string;
  imageUrl: string | null;
  unitLabel: string;
  piecesPerUnit: number;
  pieceLabel: string;
  listPrice: number | null;
  unitPrice: number;
  quantity: number;
  discount: Discount | null;
  gross: number;
  itemDiscount: number;
  orderDiscountShare: number;
  net: number;
}

export interface TransferInfo {
  bankLabel: string;
  tossBank: string;
  accountNo: string;
  holder: string;
  /** null when Toss QR is disabled, account is invalid, or total is 0. */
  deepLink: string | null;
  includeAmount: boolean;
  problem: string | null;
  /** Static KakaoPay QR image; KakaoPay cannot embed the amount, so the payer types it. */
  kakaoPayQrUrl: string | null;
}

export interface CartSnapshot {
  id: number;
  version: number;
  lines: CartLine[];
  subtotal: number;
  itemDiscountTotal: number;
  orderDiscount: Discount | null;
  orderDiscountAmount: number;
  discountTotal: number;
  total: number;
  quantityTotal: number;
  paymentMethod: PaymentMethod | null;
  cashReceived: number | null;
  change: number | null;
  memo: string;
  transfer: TransferInfo | null;
  updatedAt: string;
}

export interface HeldCart {
  id: number;
  label: string;
  total: number;
  quantityTotal: number;
  lineCount: number;
  heldAt: string;
  preview: string;
}

export interface AddItemInput {
  productId: number;
  variantId?: number | null;
  quantity?: number;
}

export interface AddCustomInput {
  name?: string;
  unitPrice: number;
  quantity?: number;
  memo?: string;
}

export interface UpdateLineInput {
  quantity?: number;
  unitPrice?: number;
  variantId?: number | null;
  discount?: Discount | null;
  name?: string;
  customMemo?: string;
}

export interface UpdateCartInput {
  paymentMethod?: PaymentMethod | null;
  cashReceived?: number | null;
  orderDiscount?: Discount | null;
  memo?: string;
}

export interface CheckoutInput {
  cartId: number;
  cartVersion: number;
  idempotencyKey: string;
  paymentMethod: PaymentMethod;
  cashReceived?: number | null;
}

export interface CheckoutResult {
  replayed: boolean;
  order: OrderDetail;
  cart: CartSnapshot;
}

// ───────────────────────── Orders ─────────────────────────

export type OrderStatus = "completed" | "cancelled";
export type OrderDisplayStatus = "completed" | "partially_refunded" | "refunded" | "cancelled";
export type RevisionSettlement = "none" | "correction" | "actual" | "unsettled";

export interface OrderItem {
  id: number;
  lineNo: number;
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
  unitPrice: number;
  quantity: number;
  gross: number;
  discount: Discount | null;
  itemDiscount: number;
  orderDiscountShare: number;
  net: number;
  refundedQuantity: number;
  refundedAmount: number;
}

export interface OrderSummary {
  id: number;
  orderNo: string;
  status: OrderStatus;
  displayStatus: OrderDisplayStatus;
  version: number;
  revisionNo: number;
  edited: boolean;
  paymentMethod: PaymentMethod;
  subtotal: number;
  discountTotal: number;
  total: number;
  refundedTotal: number;
  netTotal: number;
  quantityTotal: number;
  refundedQuantity: number;
  memo: string;
  itemsPreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentRecord {
  id: number;
  direction: "in" | "out";
  method: PaymentMethod;
  amount: number;
  source: "checkout" | "revision" | "refund" | "cancel" | "correction" | "manual";
  occurredAt: string;
  recordedAt: string;
  voidedAt: string | null;
  note: string;
}

export interface RefundRecord {
  id: number;
  kind: "partial" | "full";
  amount: number;
  quantity: number;
  reason: string;
  returnMethod: PaymentMethod | "none";
  createdAt: string;
  items: { orderItemId: number; productName: string; variantName: string | null; quantity: number; amount: number }[];
}

export interface RevisionRecord {
  id: number;
  revisionNo: number;
  kind: "original" | "edit" | "payment_method";
  reason: string;
  beforeTotal: number | null;
  afterTotal: number;
  diff: number;
  settlement: RevisionSettlement;
  settlementMethod: PaymentMethod | null;
  createdAt: string;
  snapshot: { paymentMethod: PaymentMethod; memo: string; total: number; items: Pick<OrderItem, "productName" | "variantName" | "unitPrice" | "quantity" | "net">[] };
}

export interface HistoryEntry {
  id: number;
  at: string;
  action: string;
  label: string;
  reason: string;
  before: unknown;
  after: unknown;
}

export interface OrderDetail extends OrderSummary {
  itemDiscountTotal: number;
  orderDiscount: Discount | null;
  orderDiscountAmount: number;
  cashReceived: number | null;
  changeGiven: number | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  items: OrderItem[];
  payments: PaymentRecord[];
  refunds: RefundRecord[];
  revisions: RevisionRecord[];
  history: HistoryEntry[];
  /** Σ non-voided payments in − out */
  ledgerNet: number;
  /** ledgerNet − netTotal (0 when receipts match sales) */
  ledgerDiff: number;
  canRevise: boolean;
  reviseBlockedReason: string | null;
  canCancel: boolean;
  canRefund: boolean;
}

export interface OrderQuery {
  q?: string;
  from?: string;
  to?: string;
  method?: PaymentMethod;
  status?: OrderDisplayStatus | "edited";
  sort?: "newest" | "oldest" | "amount_desc" | "amount_asc";
  limit?: number;
  offset?: number;
}

export interface OrderListResult {
  orders: OrderSummary[];
  total: number;
}

export interface ReviseLineInput {
  productId?: number | null;
  variantId?: number | null;
  isCustom?: boolean;
  name?: string;
  customMemo?: string;
  unitPrice: number;
  quantity: number;
  discount?: Discount | null;
  /** Keep the snapshot (name/code/list price) of an existing line. */
  fromItemId?: number | null;
}

export interface ReviseOrderInput {
  expectedVersion: number;
  items: ReviseLineInput[];
  orderDiscount: Discount | null;
  paymentMethod: PaymentMethod;
  memo: string;
  reason: string;
  settlement: "correction" | "actual" | "unsettled";
  settlementMethod?: PaymentMethod | null;
}

export interface RefundInput {
  expectedVersion: number;
  full?: boolean;
  items?: { orderItemId: number; quantity: number }[];
  reason: string;
  returnMethod: PaymentMethod | "none";
}

/** "void": the sale was entered by mistake and no money changed hands, so receipts are voided. */
export interface CancelInput {
  expectedVersion: number;
  reason: string;
  returnMethod: PaymentMethod | "none" | "void";
}

export interface MemoInput {
  expectedVersion: number;
  memo: string;
}

export interface PaymentMethodChangeInput {
  expectedVersion: number;
  paymentMethod: PaymentMethod;
  reason: string;
}

export interface PaymentRecordInput {
  expectedVersion: number;
  direction: "in" | "out";
  method: PaymentMethod;
  amount: number;
  reason: string;
}

// ───────────────────────── Stats ─────────────────────────

export interface StatsQuery {
  range: "today" | "yesterday" | "all" | "custom";
  from?: string;
  to?: string;
}

export interface StatsSummary {
  grossSales: number;
  itemDiscountTotal: number;
  orderDiscountTotal: number;
  discountTotal: number;
  salesAfterDiscount: number;
  refundTotal: number;
  netSales: number;
  orderCount: number;
  validOrderCount: number;
  cancelledCount: number;
  refundOrderCount: number;
  freeOrderCount: number;
  editedOrderCount: number;
  quantityTotal: number;
  refundedQuantity: number;
  netQuantity: number;
  netPieces: number;
  avgOrderValue: number;
}

export interface ProductStat {
  productId: number | null;
  code: string | null;
  name: string;
  isCustom: boolean;
  active: boolean;
  unitLabel: string;
  soldQty: number;
  refundedQty: number;
  netQty: number;
  netPieces: number;
  pieceLabel: string;
  gross: number;
  discount: number;
  refunded: number;
  netSales: number;
  share: number;
}

export interface VariantStat {
  productId: number | null;
  productName: string;
  variantId: number | null;
  variantName: string;
  soldQty: number;
  refundedQty: number;
  netQty: number;
  netSales: number;
  shareInProduct: number;
}

export interface CustomItemStat {
  name: string;
  soldQty: number;
  refundedQty: number;
  netQty: number;
  netSales: number;
}

export interface MethodStat {
  method: PaymentMethod;
  orderCount: number;
  inAmount: number;
  outAmount: number;
  netAmount: number;
}

export interface TimeBucket {
  key: string;
  label: string;
  orderCount: number;
  quantity: number;
  netSales: number;
}

export interface ReconciliationDiff {
  orderId: number;
  orderNo: string;
  netTotal: number;
  ledgerNet: number;
  diff: number;
  reasons: string[];
}

export interface Reconciliation {
  orderNetTotal: number;
  productNetTotal: number;
  ledgerNetTotal: number;
  ordersMatchProducts: boolean;
  ledgerMatchesOrders: boolean;
  diffs: ReconciliationDiff[];
}

export interface CashSummary {
  openingFloat: number;
  cashNet: number;
  expectedDrawer: number;
  countedCash: number | null;
  drawerDiff: number | null;
}

export interface StatsResult {
  generatedAt: string;
  timeZone: string;
  range: { label: string; from: string | null; to: string | null };
  summary: StatsSummary;
  products: ProductStat[];
  variants: VariantStat[];
  custom: { soldQty: number; refundedQty: number; netQty: number; netSales: number; items: CustomItemStat[] };
  methods: MethodStat[];
  hourly: TimeBucket[];
  daily: TimeBucket[];
  peakHourBySales: TimeBucket | null;
  peakHourByQuantity: TimeBucket | null;
  topByQuantity: ProductStat[];
  topBySales: ProductStat[];
  unsold: ProductStat[];
  reconciliation: Reconciliation;
  cash: CashSummary;
  booth: { boothName: string; eventName: string; logoUrl: string | null };
}

// ───────────────────────── Display ─────────────────────────

export interface DisplayLine {
  key: string;
  name: string;
  variantName: string | null;
  imageUrl: string | null;
  unitPrice: number;
  quantity: number;
  gross: number;
  discount: number;
  net: number;
}

export interface DisplayState {
  seq: number;
  cause: string;
  mode: "idle" | "cart" | "thanks";
  branding: {
    boothName: string;
    eventName: string;
    logoUrl: string | null;
    welcomeText: string;
    thanksText: string;
    theme: "light" | "dark";
    bgColor: string;
    accentColor: string;
    showImages: boolean;
    thanksAnimation: boolean;
  };
  cart: null | {
    cartId: number;
    version: number;
    lines: DisplayLine[];
    subtotal: number;
    discountTotal: number;
    total: number;
    quantityTotal: number;
    paymentMethod: PaymentMethod | null;
    cash: null | { received: number | null; change: number | null };
    /** null when transfer is not selected or nothing is configured (paymentMethod still says "transfer"). */
    transfer: null | {
      bankLabel: string;
      accountNo: string;
      holder: string;
      showAccountInfo: boolean;
      deepLink: string | null;
      kakaoPayQrUrl: string | null;
    };
  };
  thanks: null | { thanksId: number; orderNo: string; total: number; at: string };
}

export interface DisplayClientInfo {
  sessionId: string;
  deviceLabel: string;
  ip: string | null;
  connected: boolean;
  createdAt: string;
  lastSeenAt: string;
}

export interface NetworkInfo {
  port: number;
  lanEnabled: boolean;
  boundHost: string;
  addresses: { address: string; name: string; recommended: boolean }[];
  selectedAddress: string | null;
}

export interface PairingInfo {
  code: string;
  expiresAt: string;
  url: string;
}

// ───────────────────────── Realtime ─────────────────────────

export type ServerMessage =
  | { type: "hello"; role: "seller" | "display"; serverTime: string }
  | { type: "display.state"; state: DisplayState }
  | { type: "cart.updated"; cart: CartSnapshot; cause: string }
  | { type: "order.recorded"; orderId: number; orderNo: string; total: number }
  | { type: "order.updated"; orderId: number }
  | { type: "control.changed"; control: Omit<ControlStatus, "isController"> }
  | { type: "connection.status"; displays: DisplayClientInfo[]; sellers: number }
  | { type: "settings.updated"; groups: SettingsGroup[] }
  | { type: "catalog.updated" }
  | { type: "session.revoked" }
  | { type: "ping"; t: number };

// ───────────────────────── Backup ─────────────────────────

export interface BackupFileInfo {
  name: string;
  kind: "auto" | "manual" | "pre-restore";
  size: number;
  createdAt: string;
}

export interface IntegrityReport {
  ok: boolean;
  sqlite: string[];
  foreignKeys: number;
  invariants: string[];
  checkedAt: string;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
