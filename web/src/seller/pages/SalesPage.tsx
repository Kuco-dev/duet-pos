import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Archive, Banknote, Copy, ImageOff, Minus, Monitor, Plus, Search, ShoppingCart, Trash2, X } from "lucide-react";
import { MAX_ORDER_TOTAL, MAX_QUANTITY, MAX_UNIT_PRICE } from "@shared/money.ts";
import type { CartLine, CartSnapshot, CheckoutInput, CheckoutResult, Discount, DiscountType, HeldCart, PaymentMethod, Product, ProductStat, StatsResult, UpdateCartInput, UpdateLineInput } from "@shared/types.ts";
import { Badge, Button, ConfirmDialog, EmptyState, IconButton, Input, Keypad, Modal, MoneyInput, NumberInput, SegmentedControl, Select, Spinner, Toggle, type KeypadKey } from "../../components/ui.tsx";
import { ApiError, api, newIdempotencyKey } from "../../lib/api.ts";
import { copyText, dateTime, METHOD_LABEL, num, won } from "../../lib/format.ts";
import { qrDataUrl } from "../../lib/qr.ts";
import { shortcutsBlocked } from "../shortcuts.ts";
import { useSeller } from "../store.tsx";
import "./sales.css";

const methods = [{ value: "cash", label: METHOD_LABEL.cash }, { value: "transfer", label: METHOD_LABEL.transfer }] as const;
const discountTypes = [{ value: "amount", label: "금액" }, { value: "percent", label: "비율" }] as const;
const activeVariants = (product?: Product) => product?.variants.filter((variant) => variant.active).sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id) ?? [];
const discountLabel = (discount: Discount | null) => !discount ? "할인 없음" : discount.type === "amount" ? won(discount.value) : `${discount.value}%`;

function adjustAmount(amount: number | null, key: KeypadKey) {
  if (key === "clear") return null;
  const text = amount == null ? "" : String(amount);
  if (key === "backspace") return text.length > 1 ? Number(text.slice(0, -1)) : null;
  const next = Number(text + key);
  return next <= MAX_UNIT_PRICE ? next : amount;
}

function useMobile() {
  const [mobile, setMobile] = useState(() => matchMedia("(max-width: 820px)").matches);
  useEffect(() => {
    const query = matchMedia("(max-width: 820px)");
    const change = () => setMobile(query.matches);
    query.addEventListener("change", change);
    change();
    return () => query.removeEventListener("change", change);
  }, []);
  return mobile;
}

function useCartDraft<T>(cartId: number | undefined, confirmed: T, delay: number, save: (value: T) => Promise<CartSnapshot | null>) {
  const [draft, setDraft] = useState<{ cartId: number | undefined; value: T } | null>(null);
  const current = draft?.cartId === cartId ? draft : null;
  const saveValue = useRef(save);
  useEffect(() => { saveValue.current = save; }, [save]);
  useEffect(() => {
    if (!current || cartId == null) return;
    const timer = window.setTimeout(() => {
      void saveValue.current(current.value).finally(() => setDraft((latest) => latest === current ? null : latest));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [current, cartId, delay]);
  return { value: current ? current.value : confirmed, pending: current !== null, change: (value: T) => setDraft({ cartId, value }) };
}

type Editor = { kind: "custom" | "hold" | "held" | "clear" | "orderDiscount" } | { kind: "price" | "lineDiscount"; id: number };
type Picker = { product: Product; anchor: HTMLElement; left: number; top: number };

export default function SalesPage({ active = true }: { active?: boolean }) {
  const { catalog, settings, saveSettings, cart, cartBusy, mutateCart, control, orderTick, toast, reportError } = useSeller();
  const mobile = useMobile();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<number | null>(null);
  const [popular, setPopular] = useState<ProductStat[]>([]);
  const [localOrderTick, setLocalOrderTick] = useState(0);
  const [savingImages, setSavingImages] = useState(false);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [pickerCounts, setPickerCounts] = useState<Record<string, number>>({});
  const pickerRef = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<CartSnapshot | null>(null);
  const [unresolved, setUnresolved] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const checkoutLock = useRef(false);
  const attemptRef = useRef<{ cartId: number; version: number; key: string } | null>(null);
  const requestRef = useRef<CheckoutInput | null>(null);
  const controlledElsewhere = !!control?.controllerSessionId && !control.isController;
  const readOnly = controlledElsewhere || checkoutBusy || unresolved;
  const showImages = settings?.seller.showImages ?? true;
  const patch = (body: UpdateCartInput) => mutateCart(() => api.patch<CartSnapshot>("/api/cart", body));
  const patchLine = (id: number, body: UpdateLineInput) => mutateCart(() => api.patch<CartSnapshot>(`/api/cart/items/${id}`, body));
  const cash = useCartDraft(cart?.id, cart?.cashReceived ?? null, 250, (value) => readOnly || cart?.paymentMethod !== "cash" ? Promise.resolve(null) : patch({ cashReceived: value }));
  const memo = useCartDraft(cart?.id, cart?.memo ?? "", 320, (value) => readOnly ? Promise.resolve(null) : patch({ memo: value }));
  const insufficient = cart?.paymentMethod === "cash" && cart.cashReceived != null && cart.cashReceived < cart.total;
  const canCheckout = !!cart?.lines.length && !!cart.paymentMethod && !cartBusy && !readOnly && !insufficient && !cash.pending && !memo.pending;
  const canManage = !readOnly && !cartBusy && !cash.pending && !memo.pending;
  const products = (catalog?.products ?? []).filter((product) => product.active && !product.isCustom).sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id);
  const categories = (catalog?.categories ?? []).filter((entry) => entry.active).sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id);
  const selectedCategory = categories.some((entry) => entry.id === category) ? category : null;
  const term = query.trim().toLocaleLowerCase("ko-KR");
  const filtered = products.filter((product) => (selectedCategory == null || selectedCategory === product.categoryId) && (!term || `${product.name} ${product.code}`.toLocaleLowerCase("ko-KR").includes(term)));
  const quick = popular.flatMap((entry) => {
    const product = products.find((candidate) => candidate.id === entry.productId);
    return product ? [product] : [];
  }).slice(0, 6);
  const quantities = new Map<number, number>();
  for (const line of cart?.lines ?? []) if (line.productId != null) quantities.set(line.productId, (quantities.get(line.productId) ?? 0) + line.quantity);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void api.get<StatsResult>("/api/stats?range=today").then((result) => { if (!cancelled) setPopular(result.topByQuantity); }).catch(() => {});
    return () => { cancelled = true; };
  }, [active, orderTick, localOrderTick]);

  const closePicker = () => { picker?.anchor.focus(); setPicker(null); };
  useEffect(() => {
    if (!picker || mobile || !active) return;
    pickerRef.current?.querySelector("button")?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !pickerRef.current?.contains(event.target) && !picker.anchor.contains(event.target)) setPicker(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); picker.anchor.focus(); setPicker(null); }
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("pointerdown", outside); window.removeEventListener("keydown", escape); };
  }, [picker, mobile, active]);

  const toggleImages = (value: boolean) => {
    if (!settings || savingImages) return;
    setSavingImages(true);
    void saveSettings("seller", { showImages: value }).catch(reportError).finally(() => setSavingImages(false));
  };

  const submitCheckout = async (snapshot: CartSnapshot | null, retry = false) => {
    if (checkoutLock.current || controlledElsewhere) return;
    if (!retry) {
      if (!snapshot?.paymentMethod || !canCheckout) return;
      if (snapshot.id !== cart?.id || snapshot.version !== cart.version) {
        setConfirmation(null);
        toast("장바구니가 변경되었습니다. 결제 금액을 다시 확인하세요.", "error");
        return;
      }
      let attempt = attemptRef.current;
      if (!attempt || attempt.cartId !== snapshot.id || attempt.version !== snapshot.version) {
        attempt = { cartId: snapshot.id, version: snapshot.version, key: newIdempotencyKey() };
        attemptRef.current = attempt;
      }
      requestRef.current = { cartId: attempt.cartId, cartVersion: attempt.version, idempotencyKey: attempt.key, paymentMethod: snapshot.paymentMethod, cashReceived: snapshot.cashReceived };
    }
    const request = requestRef.current;
    if (!request) return;
    checkoutLock.current = true;
    setCheckoutBusy(true);
    setConfirmation(null);
    try {
      const result = await api.post<CheckoutResult>("/api/cart/checkout", request);
      attemptRef.current = null;
      requestRef.current = null;
      setUnresolved(false);
      setCartOpen(false);
      await mutateCart(async () => result.cart);
      setLocalOrderTick((tick) => tick + 1);
      toast(`${result.order.orderNo} · ${won(result.order.total)} 판매를 등록했습니다.`, "success");
    } catch (error) {
      if ((error instanceof ApiError && error.status === 0) || error instanceof TypeError || error instanceof SyntaxError) { setUnresolved(true); }
      else if (error instanceof ApiError && error.status === 409 && ["CART_VERSION_MISMATCH", "CART_CHANGED"].includes(error.code)) {
        setUnresolved(false);
        await mutateCart(() => api.get<CartSnapshot>("/api/cart"));
        toast("장바구니가 변경되었습니다. 결제 금액을 다시 확인하세요.", "error");
      } else if (retry) {
        toast(error instanceof Error ? error.message : "저장 결과를 확인하지 못했습니다.", "error");
      } else { reportError(error); }
    } finally { checkoutLock.current = false; setCheckoutBusy(false); }
  };

  const openCheckout = (forceConfirm = false) => {
    if (!cart || !canCheckout) return;
    if (forceConfirm || settings?.seller.confirmCheckout !== false) setConfirmation(cart);
    else void submitCheckout(cart);
  };

  useEffect(() => {
    if (!active || !settings?.seller.shortcutsEnabled) return;
    const keydown = (event: KeyboardEvent) => {
      if (shortcutsBlocked(event)) return;
      if (event.altKey) {
        if (event.code === "KeyI" || event.key.toLowerCase() === "i") { event.preventDefault(); toggleImages(!showImages); }
        return;
      }
      switch (event.key) {
        case "/": case "F2": event.preventDefault(); search.current?.focus(); break;
        case "F4": event.preventDefault(); if (!readOnly && cart) setEditor({ kind: "custom" }); break;
        case "F7": case "F8": event.preventDefault(); if (!readOnly && !cartBusy && !cash.pending && cart) void patch({ paymentMethod: event.key === "F7" ? "cash" : "transfer" }); break;
        case "F9": event.preventDefault(); openCheckout(true); break;
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });

  const add = (product: Product, variantId?: number | null) => mutateCart(() => api.post<CartSnapshot>("/api/cart/items", { productId: product.id, variantId }));
  const selectProduct = (product: Product, event: MouseEvent<HTMLButtonElement>) => {
    if (readOnly || !cart) return;
    if (!activeVariants(product).length) { void add(product); return; }
    const anchor = event.currentTarget;
    const bounds = anchor.getBoundingClientRect();
    setPickerCounts({});
    setPicker({ product, anchor, left: Math.max(8, Math.min(bounds.left, innerWidth - 296)), top: Math.max(8, Math.min(bounds.bottom + 6, innerHeight - 320)) });
  };

  const pickerButtons = picker && <div className="sales-options">{[...activeVariants(picker.product), null].map((variant) => {
    const key = String(variant?.id ?? "none");
    return <Button key={key} disabled={readOnly} onClick={() => {
      void add(picker.product, variant?.id ?? null).then((result) => { if (result) setPickerCounts((counts) => ({ ...counts, [key]: (counts[key] ?? 0) + 1 })); });
    }}><span>{variant?.name ?? "옵션 미지정"}</span>{variant?.price != null && variant.price !== picker.product.price && <strong>{won(variant.price)}</strong>}{!!pickerCounts[key] && <Badge tone="accent">+{pickerCounts[key]}</Badge>}</Button>;
  })}</div>;

  const cartPanel = cart && <section className="sales-cart" aria-label="장바구니">
    {!mobile && <header className="sales-cart-head"><ShoppingCart size={18} /><h2>장바구니</h2><Badge>{num(cart.quantityTotal)}개</Badge></header>}
    <div className="sales-cart-scroll">
      {cart.lines.length ? <ul className="sales-lines">{cart.lines.map((line) => <CartItem key={line.id} line={line} product={catalog?.products.find((product) => product.id === line.productId)} disabled={readOnly || cartBusy}
        patch={(body) => patchLine(line.id, body)} editPrice={() => setEditor({ kind: "price", id: line.id })} editDiscount={() => setEditor({ kind: "lineDiscount", id: line.id })}
        remove={() => void mutateCart(() => api.del<CartSnapshot>(`/api/cart/items/${line.id}`))} />)}</ul> : <EmptyState icon={<ShoppingCart size={24} />} title="장바구니가 비어 있습니다." />}
      <label className="ui-field sales-memo"><span>주문 메모</span><textarea className="ui-input" rows={2} value={memo.value} disabled={readOnly} maxLength={500} onChange={(event) => memo.change(event.target.value)} /></label>
      <div className="sales-cart-actions">
        <Button size="sm" disabled={!canManage || !cart.lines.length} onClick={() => setEditor({ kind: "orderDiscount" })}>주문 할인{cart.orderDiscount ? ` · ${discountLabel(cart.orderDiscount)}` : ""}</Button>
        <Button size="sm" disabled={!canManage || !cart.lines.length} onClick={() => setEditor({ kind: "hold" })}>보류</Button>
        <Button size="sm" onClick={() => setEditor({ kind: "held" })}><Archive size={15} />불러오기</Button>
        <IconButton label="장바구니 전체 비우기" size="sm" disabled={!canManage || !cart.lines.length} onClick={() => setEditor({ kind: "clear" })}><Trash2 size={17} /></IconButton>
      </div>
    </div>
    <div className="sales-checkout">
      <dl className="sales-totals">
        <div><dt>총 수량</dt><dd>{num(cart.quantityTotal)}개</dd></div>
        <div><dt>할인 전 금액</dt><dd>{won(cart.subtotal)}</dd></div>
        <div><dt>할인 금액</dt><dd>{won(cart.discountTotal)}</dd></div>
        <div className="sales-total"><dt>결제 금액</dt><dd>{won(cart.total)}</dd></div>
      </dl>
      <SegmentedControl<PaymentMethod> label="결제 방식" options={methods} value={cart.paymentMethod} disabled={readOnly || cartBusy || cash.pending} onChange={(paymentMethod) => { if (paymentMethod !== cart.paymentMethod) void patch({ paymentMethod }); }} />
      {cart.paymentMethod === "cash" && <CashFields total={cart.total} value={cash.value} change={cart.change} disabled={readOnly} insufficient={insufficient} onChange={cash.change} />}
      {cart.paymentMethod === "transfer" && <TransferFields info={cart.transfer} />}
      <Button className="sales-submit" variant="primary" size="lg" disabled={!canCheckout} loading={checkoutBusy} onClick={() => openCheckout()}>판매 완료</Button>
    </div>
  </section>;

  return <div className="sales-layout">
    <section className="sales-products" aria-label="상품 선택">
      <header className="sales-product-head">
        <div className="sales-heading"><h1>판매</h1><IconButton label="디스플레이 대기화면" disabled={readOnly} onClick={() => void api.post("/api/display/reset").then(() => toast("구매자 디스플레이를 대기 화면으로 전환했습니다.", "success")).catch(reportError)}><Monitor size={19} /></IconButton></div>
        <div className="sales-toolbar"><div className="sales-search"><Search size={17} /><Input ref={search} type="search" aria-label="상품 검색" placeholder="상품명 또는 코드" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
          <Toggle label="이미지" checked={showImages} disabled={!settings || savingImages} onChange={toggleImages} />
          <Button size="sm" disabled={readOnly || !cart} onClick={() => setEditor({ kind: "custom" })}><Plus size={16} />기타 상품</Button>
        </div>
        <div className="sales-categories" aria-label="상품 분류" role="group">
          <Button size="sm" aria-pressed={selectedCategory == null} onClick={() => setCategory(null)}>전체</Button>
          {categories.map((entry) => <Button key={entry.id} size="sm" aria-pressed={selectedCategory === entry.id} onClick={() => setCategory(entry.id)}>{entry.name}</Button>)}
        </div>
      </header>
      <div className="sales-product-scroll">
        {!!quick.length && <section className="sales-popular"><h2>오늘 많이 판매한 상품</h2><div>{quick.map((product) => <Button size="sm" key={product.id} disabled={readOnly || !cart} onClick={(event) => selectProduct(product, event)}>{product.name}</Button>)}</div></section>}
        {!catalog && <div className="sales-loading"><Spinner label="상품 목록을 불러오는 중" /></div>}
        {catalog && !filtered.length && <EmptyState title={term ? "검색 결과가 없습니다." : "표시할 상품이 없습니다."} />}
        <div className={`sales-grid ${showImages ? "sales-with-images" : ""}`}>
          {filtered.map((product) => <button className="sales-product" type="button" key={product.id} disabled={readOnly || !cart} onClick={(event) => selectProduct(product, event)}>
            {showImages && <span className="sales-product-image">{product.imageUrl ? <img src={product.imageUrl} alt="" loading="lazy" /> : <ImageOff size={23} aria-hidden="true" />}</span>}
            <span className="sales-product-copy"><span className="sales-product-code">{product.code}{!!quantities.get(product.id) && <Badge tone="accent">{num(quantities.get(product.id))}개</Badge>}</span><strong>{product.name}</strong><span className="sales-product-price">{won(product.price)}</span></span>
          </button>)}
          <button className="sales-product sales-custom-card" type="button" disabled={readOnly || !cart} onClick={() => setEditor({ kind: "custom" })}><Plus size={22} /><strong>기타 상품</strong></button>
        </div>
      </div>
    </section>
    {mobile ? <>
      <div className="sales-mobile-bar"><div><span>결제 금액 · {num(cart?.quantityTotal ?? 0)}개</span><strong>{won(cart?.total)}</strong></div><Button variant="primary" disabled={!cart} onClick={() => setCartOpen(true)}><ShoppingCart size={18} />장바구니</Button></div>
      <Modal open={active && cartOpen} title="장바구니" onClose={() => setCartOpen(false)} className="sales-cart-sheet">{cartPanel}</Modal>
    </> : cartPanel ?? <div className="sales-loading"><Spinner label="장바구니를 불러오는 중" /></div>}
    {active && picker && (mobile ? <Modal open title={`${picker.product.name} 옵션`} onClose={closePicker}>{pickerButtons}</Modal> :
      <div className="sales-picker" role="dialog" aria-label={`${picker.product.name} 옵션`} ref={pickerRef} data-shortcut-modal style={{ left: picker.left, top: picker.top }}>
        <header><strong>{picker.product.name}</strong><IconButton label="옵션 닫기" size="sm" onClick={closePicker}><X size={17} /></IconButton></header>{pickerButtons}
      </div>)}
    {active && editor && cart && <CartEditor key={`${cart.id}:${editor.kind}:${"id" in editor ? editor.id : ""}`} editor={editor} cart={cart} close={() => setEditor(null)} disabled={readOnly || cartBusy} patch={patch} patchLine={patchLine} />}
    <ConfirmDialog open={active && !!confirmation} title="판매 완료" onClose={() => setConfirmation(null)} confirmLabel="판매 완료" enterConfirms disabled={!canCheckout} onConfirm={() => void submitCheckout(confirmation)}>
      <dl className="sales-totals"><div><dt>결제 방식</dt><dd>{confirmation?.paymentMethod && METHOD_LABEL[confirmation.paymentMethod]}</dd></div><div className="sales-total"><dt>결제 금액</dt><dd>{won(confirmation?.total)}</dd></div></dl>
    </ConfirmDialog>
    <Modal open={unresolved} title="판매 저장 결과 확인" onClose={() => {}} dismissible={false} footer={<Button variant="primary" loading={checkoutBusy} disabled={controlledElsewhere} onClick={() => void submitCheckout(null, true)}>다시 시도</Button>}>
      <p>저장 결과를 확인하지 못했습니다. 다시 시도해도 중복 판매되지 않습니다.</p>
      {controlledElsewhere && <p role="alert">판매를 진행 중인 기기에서 제어권을 해제한 뒤 다시 시도하세요.</p>}
    </Modal>
  </div>;
}

function CartItem({ line, product, disabled, patch, editPrice, editDiscount, remove }: {
  line: CartLine; product?: Product; disabled: boolean; patch: (body: UpdateLineInput) => Promise<CartSnapshot | null>; editPrice: () => void; editDiscount: () => void; remove: () => void;
}) {
  const [draft, setDraft] = useState<number | null>(line.quantity);
  const [editing, setEditing] = useState(false);
  const options = activeVariants(product);
  const discount = line.itemDiscount + line.orderDiscountShare;
  return <li className="sales-line">
    <div className="sales-line-title"><strong>{line.name}</strong><IconButton size="sm" label={`${line.name} 삭제`} disabled={disabled} onClick={remove}><Trash2 size={16} /></IconButton></div>
    {!!options.length ? <Select aria-label={`${line.name} 옵션 변경`} value={line.variantId ?? ""} disabled={disabled} onChange={(event) => void patch({ variantId: event.target.value ? Number(event.target.value) : null })}>
      <option value="">옵션 미지정</option>{line.variantId != null && !options.some((option) => option.id === line.variantId) && <option disabled value={line.variantId}>{line.variantName}</option>}
      {options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
    </Select> : line.variantName && <p>{line.variantName}</p>}
    {line.customMemo && <p className="sales-line-note">{line.customMemo}</p>}
    <div className="sales-line-controls">
      <Button size="sm" onClick={editPrice} disabled={disabled} aria-label={`${line.name} 단가 수정`}>{won(line.unitPrice)}</Button>
      <div className="sales-stepper"><IconButton size="sm" label="수량 줄이기" disabled={disabled || line.quantity <= 1} onClick={() => void patch({ quantity: line.quantity - 1 })}><Minus size={15} /></IconButton>
        <NumberInput aria-label={`${line.name} 수량`} value={editing ? draft : line.quantity} disabled={disabled} onFocus={() => { setDraft(line.quantity); setEditing(true); }} onChange={setDraft}
          onBlur={() => { setEditing(false); if (draft !== null && draft >= 1 && draft <= MAX_QUANTITY && draft !== line.quantity && !disabled) void patch({ quantity: draft }); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} />
        <IconButton size="sm" label="수량 늘리기" disabled={disabled || line.quantity >= MAX_QUANTITY} onClick={() => void patch({ quantity: line.quantity + 1 })}><Plus size={15} /></IconButton>
      </div>
    </div>
    {line.listPrice != null && line.listPrice !== line.unitPrice && <small className="sales-line-note">정가 {won(line.listPrice)}</small>}
    <div className="sales-line-bottom"><Button variant="ghost" size="sm" disabled={disabled} onClick={editDiscount}>{line.discount ? `할인 ${discountLabel(line.discount)}` : "항목 할인"}</Button><span>{discount > 0 && <small>{won(line.gross)} − {won(discount)}</small>}<strong>{won(line.net)}</strong></span></div>
  </li>;
}

function CashFields({ total, value, change, disabled, insufficient, onChange }: { total: number; value: number | null; change: number | null; disabled: boolean; insufficient: boolean; onChange: (value: number | null) => void }) {
  const fixed = [10_000, 50_000, 100_000];
  const next = [...new Set([1000, 5000, 10_000, 50_000].map((bill) => Math.ceil(total / bill) * bill))].filter((amount) => amount > total && amount <= MAX_ORDER_TOTAL && !fixed.includes(amount)).slice(0, 2);
  return <div className="sales-payment"><div className="sales-cash-main"><MoneyInput label="받은 금액" value={value} onChange={(amount) => { if (amount == null || amount <= MAX_ORDER_TOTAL) onChange(amount); }} disabled={disabled} />
    <div className="sales-change"><span>거스름돈</span><strong>{won(change)}</strong></div></div>
    <div className="sales-bills"><Button size="sm" disabled={disabled} onClick={() => onChange(total)}>금액 그대로</Button>
      {[...fixed, ...next].map((amount, index) => <Button size="sm" key={amount} disabled={disabled || amount < total} onClick={() => onChange(amount)}>{index < 3 ? `${amount / 10_000}만` : won(amount)}</Button>)}</div>
    {insufficient && <p className="pos-error" role="alert"><Banknote size={15} /> 받은 금액이 결제 금액보다 적습니다.</p>}
  </div>;
}

function TransferFields({ info }: { info: CartSnapshot["transfer"] }) {
  const [preview, setPreview] = useState<{ link: string; url: string | null } | null>(null);
  const [copyFallback, setCopyFallback] = useState(false);
  const account = useRef<HTMLInputElement>(null);
  const { toast } = useSeller();
  const link = info?.deepLink;
  const kakaoQr = info?.kakaoPayQrUrl;
  useEffect(() => {
    if (!link) return;
    let cancelled = false;
    void qrDataUrl(link, 160).then(
      (url) => { if (!cancelled) setPreview({ link, url }); },
      () => { if (!cancelled) setPreview({ link, url: null }); },
    );
    return () => { cancelled = true; };
  }, [link]);
  if (!info?.accountNo && !kakaoQr) return <div className="sales-payment sales-transfer-warning" role="status">
    <p>계좌 정보가 없어 구매자 화면에 송금 안내가 표시되지 않습니다.</p>
    <button type="button" className="sales-settings-link" onClick={() => {
      history.pushState(null, "", "/pos/settings");
      window.dispatchEvent(new PopStateEvent("popstate"));
    }}>설정 &gt; 계좌 및 토스 QR</button>에서 등록하세요.
  </div>;
  return <div className="sales-payment sales-transfer">
    {info?.accountNo && <div>{(info.bankLabel || info.holder) && <strong>{[info.bankLabel, info.holder].filter(Boolean).join(" · ")}</strong>}<div className="sales-account">
      <Input ref={account} value={info.accountNo} aria-label="계좌번호" readOnly /><IconButton label="계좌번호 복사" size="sm" onClick={() => {
        void copyText(info.accountNo).then((copied) => {
          setCopyFallback(!copied);
          if (copied) toast("계좌번호를 복사했습니다.", "success");
          else { account.current?.focus(); account.current?.select(); }
        });
      }}><Copy size={15} /></IconButton></div>{copyFallback && <p>선택한 계좌번호를 복사하세요.</p>}
      {!link && info.problem && <p>{info.problem}</p>}
    </div>}
    {(link || kakaoQr) && <div className="sales-payment-qrs">
      {link && <figure><figcaption>토스</figcaption>{preview?.link === link && preview.url ?
        <img className="sales-qr" src={preview.url} alt="토스 송금 QR" width={76} height={76} /> :
        <div className="sales-qr sales-qr-placeholder">{preview?.link === link ?
          <span role="status">QR을 표시할 수 없습니다.</span> : <Spinner label="토스 QR 생성 중" />}</div>}</figure>}
      {kakaoQr && <figure><figcaption>카카오페이</figcaption>
        <img className="sales-qr" src={kakaoQr} alt="카카오페이 송금 QR" width={76} height={76} />
      </figure>}
    </div>}
  </div>;
}

function CartEditor({ editor, cart, close, disabled, patch, patchLine }: {
  editor: Editor; cart: CartSnapshot; close: () => void; disabled: boolean;
  patch: (body: UpdateCartInput) => Promise<CartSnapshot | null>; patchLine: (id: number, body: UpdateLineInput) => Promise<CartSnapshot | null>;
}) {
  const { mutateCart, reportError } = useSeller();
  const line = "id" in editor ? cart.lines.find((entry) => entry.id === editor.id) : undefined;
  const discount = editor.kind === "orderDiscount" ? cart.orderDiscount : line?.discount;
  const [discountType, setDiscountType] = useState<DiscountType>(discount?.type ?? "amount");
  const [amount, setAmount] = useState<number | null>(editor.kind === "price" ? line?.unitPrice ?? null : discount?.value ?? null);
  const [quantity, setQuantity] = useState<number | null>(1);
  const [name, setName] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const run = async (action: () => Promise<CartSnapshot | null>) => {
    if (lock.current || disabled) return;
    lock.current = true; setBusy(true); setError("");
    try { if (await action()) close(); else setError("변경 사항을 저장하지 못했습니다. 다시 시도하세요."); }
    catch (err) { reportError(err); setError("변경 사항을 저장하지 못했습니다."); }
    finally { lock.current = false; setBusy(false); }
  };
  const post = (path: string, body?: unknown) => mutateCart(() => api.post<CartSnapshot>(path, body));
  if (editor.kind === "held") return <HeldCarts cart={cart} close={close} disabled={disabled} />;
  if (editor.kind === "clear") return <ConfirmDialog open title="장바구니 비우기" onClose={close} confirmLabel="전체 비우기" danger loading={busy} disabled={disabled} onConfirm={() => void run(() => post("/api/cart/clear"))}>상품과 주문 메모, 결제 정보를 지우시겠습니까?{error && <p role="alert" className="pos-error">{error}</p>}</ConfirmDialog>;
  if ("id" in editor && !line) return <Modal open title="장바구니 변경" onClose={close}><p>선택한 상품이 장바구니에 없습니다.</p></Modal>;

  let title: string;
  let content: ReactNode;
  let valid: boolean;
  let action: () => Promise<CartSnapshot | null>;
  let extra: ReactNode;
  if (editor.kind === "custom") {
    title = "기타 상품 추가";
    valid = amount != null && amount <= MAX_UNIT_PRICE && quantity != null && quantity >= 1 && quantity <= MAX_QUANTITY;
    action = () => post("/api/cart/custom", { name: name.trim() || undefined, unitPrice: amount, quantity, memo });
    content = <><Input label="상품명" placeholder="기타" value={name} maxLength={100} onChange={(event) => setName(event.target.value)} /><div className="sales-form-pair"><MoneyInput label="단가 (원)" value={amount} onChange={setAmount} /><NumberInput label="수량" value={quantity} onChange={setQuantity} /></div>
      <Keypad onKey={(key) => setAmount((value) => adjustAmount(value, key))} /><Input label="상품 메모" value={memo} maxLength={500} onChange={(event) => setMemo(event.target.value)} /></>;
  } else if (editor.kind === "hold") {
    title = "주문 보류"; valid = true;
    action = () => post("/api/cart/hold", { label: name });
    content = <Input label="보류 이름" placeholder="선택 사항" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />;
  } else if (editor.kind === "price" && line) {
    title = "단가 수정"; valid = amount != null && amount <= MAX_UNIT_PRICE;
    action = () => patchLine(line.id, { unitPrice: amount! });
    content = <><p>{line.name}</p><MoneyInput autoFocus label="단가 (원)" value={amount} onChange={setAmount} /><Keypad onKey={(key) => setAmount((value) => adjustAmount(value, key))} /></>;
  } else {
    title = line ? "항목 할인" : "주문 할인";
    const limit = discountType === "percent" ? 100 : Math.min(MAX_ORDER_TOTAL, line?.gross ?? cart.subtotal - cart.itemDiscountTotal);
    valid = amount != null && amount <= limit;
    const save = (value: Discount | null) => line ? patchLine(line.id, { discount: value }) : patch({ orderDiscount: value });
    action = () => save(amount === 0 ? null : { type: discountType, value: amount! });
    extra = discount && <Button disabled={busy || disabled} onClick={() => void run(() => save(null))}>할인 해제</Button>;
    content = <><SegmentedControl<DiscountType> label="할인 방식" options={discountTypes} value={discountType} onChange={(value) => { setDiscountType(value); setAmount(null); }} />
      {discountType === "amount" ? <MoneyInput label={`할인 금액 (최대 ${won(limit)})`} value={amount} onChange={setAmount} /> : <NumberInput label="할인율 (0~100%)" value={amount} onChange={setAmount} />}</>;
  }
  return <Modal open title={title} onClose={close} dismissible={!busy}><form className="sales-editor" onSubmit={(event) => { event.preventDefault(); if (valid) void run(action); }}>
    {content}{error && <p className="pos-error" role="alert">{error}</p>}
    <div className="ui-actions">{extra}<Button onClick={close} disabled={busy}>취소</Button><Button type="submit" variant="primary" disabled={!valid || disabled} loading={busy}>{editor.kind === "custom" ? "추가" : editor.kind === "hold" ? "보류" : "저장"}</Button></div>
  </form></Modal>;
}

function HeldCarts({ cart, close, disabled }: { cart: CartSnapshot; close: () => void; disabled: boolean }) {
  const { mutateCart, reportError, settings } = useSeller();
  const [orders, setOrders] = useState<HeldCart[] | null>(null);
  const [error, setError] = useState("");
  const [decision, setDecision] = useState<{ order: HeldCart; remove: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let cancelled = false;
    void api.get<HeldCart[]>("/api/cart/held").then((result) => { if (!cancelled) setOrders(result); }).catch((err) => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, []);
  const confirm = async () => {
    if (!decision || lock.current || disabled) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const path = `/api/cart/held/${decision.order.id}`;
      if (decision.remove) { setOrders(await api.del<HeldCart[]>(path)); setDecision(null); }
      else if (await mutateCart(() => api.post<CartSnapshot>(`${path}/resume`))) close();
      else { setError("보류 주문을 불러오지 못했습니다."); setDecision(null); }
    } catch (err) { reportError(err); setError(err instanceof Error ? err.message : "보류 주문을 변경하지 못했습니다."); setDecision(null); }
    finally { lock.current = false; setBusy(false); }
  };
  return <><Modal open title="보류 주문" onClose={close} dismissible={!busy}>
    {error && <p className="pos-error" role="alert">{error}</p>}
    {!orders ? !error && <Spinner label="보류 주문을 불러오는 중" /> : orders.length ? <ul className="sales-held">{orders.map((order) => <li key={order.id}>
      <div><strong>{order.label || "보류 주문"}</strong><small>{dateTime(order.heldAt, settings?.booth.timeZone)} · {num(order.quantityTotal)}개</small><p>{order.preview}</p><strong>{won(order.total)}</strong></div>
      <div className="sales-held-actions"><Button size="sm" disabled={disabled || busy} onClick={() => setDecision({ order, remove: false })}>불러오기</Button><IconButton size="sm" label="보류 주문 삭제" disabled={disabled || busy} onClick={() => setDecision({ order, remove: true })}><Trash2 size={16} /></IconButton></div>
    </li>)}</ul> : <EmptyState title="보류 주문이 없습니다." />}
  </Modal><ConfirmDialog open={!!decision} title={decision?.remove ? "보류 주문 삭제" : "보류 주문 불러오기"} onClose={() => setDecision(null)} confirmLabel={decision?.remove ? "삭제" : "불러오기"} danger={decision?.remove} loading={busy} disabled={disabled} onConfirm={() => void confirm()}>
    {decision?.remove ? "보류 주문을 삭제하시겠습니까?" : cart.lines.length ? "현재 장바구니를 보류하고 선택한 주문을 불러오시겠습니까?" : "선택한 주문을 불러오시겠습니까?"}
  </ConfirmDialog></>;
}