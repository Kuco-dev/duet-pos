import { useId, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { MAX_QUANTITY, priceOrder } from "@shared/money.ts";
import type { Discount, DiscountType, Product, ReviseLineInput, ReviseOrderInput, Variant } from "@shared/types.ts";
import { Button, IconButton, Input, Modal, MoneyInput, NumberInput, Select } from "../../components/ui.tsx";
import { signedWon, won } from "../../lib/format.ts";
import { useSeller } from "../store.tsx";
import type { OrderEditorProps } from "./OrderActionDialog.tsx";
import { errorText, MethodSelect, QuantityStepper } from "./orderUi.tsx";

type DiscountDraft = { type: DiscountType; value: number | null };
type DraftLine = Omit<ReviseLineInput, "unitPrice" | "quantity" | "discount"> & {
  key: number; label: string; variantName: string | null; unitPrice: number | null; quantity: number | null; discount: DiscountDraft | null;
};
const MAX_LINES = 200;
const activeVariants = (product?: Product): Variant[] => product?.variants.filter((variant) => variant.active) ?? [];
const resolvedDiscount = (discount: DiscountDraft | null): Discount | null => discount && { type: discount.type, value: discount.value ?? 0 };

function DiscountField({ label, value, onChange }: { label: string; value: DiscountDraft | null; onChange: (value: DiscountDraft | null) => void }) {
  return <div className="orders-two">
    <Select label={label} value={value?.type ?? ""} onChange={(event) => {
      const type = event.currentTarget.value as DiscountType | "";
      onChange(type ? { type, value: null } : null);
    }}><option value="">할인 없음</option><option value="amount">금액</option><option value="percent">비율</option></Select>
    {value?.type === "amount" && <MoneyInput label={`${label} 금액 (원)`} required value={value.value} onChange={(next) => onChange({ type: "amount", value: next })} />}
    {value?.type === "percent" && <NumberInput label={`${label} 비율 (%)`} required value={value.value} onChange={(next) => onChange({ type: "percent", value: next })} />}
  </div>;
}

function VariantSelect({ product, value, snapshot, onChange }: { product: Product; value: string; snapshot?: string | null; onChange: (value: string) => void }) {
  const options = activeVariants(product);
  const retainSnapshot = value !== "" && value !== "none" && !options.some((option) => String(option.id) === value);
  return <Select label="옵션" value={value} onChange={(event) => onChange(event.currentTarget.value)}>
    <option value="" disabled>옵션을 선택하세요</option><option value="none">옵션 미지정</option>
    {retainSnapshot && <option value={value}>{snapshot || "기존 옵션"} (기존)</option>}
    {options.map((option) => <option key={option.id} value={option.id}>{option.name} · {won(option.price ?? product.price)}</option>)}
  </Select>;
}

function ProductPicker({ products, disabled, onAdd }: { products: Product[]; disabled: boolean; onAdd: (product: Product, variant: Variant | null) => void }) {
  const [search, setSearch] = useState("");
  const [productId, setProductId] = useState("");
  const [variantId, setVariantId] = useState("");
  const query = search.trim().toLocaleLowerCase("ko-KR");
  const matches = products.filter((product) => `${product.name} ${product.code}`.toLocaleLowerCase("ko-KR").includes(query));
  const selected = matches.find((product) => String(product.id) === productId);
  const hasOptions = !!selected?.variants.length;
  const variant = activeVariants(selected).find((option) => String(option.id) === variantId) ?? null;
  const canAdd = !!selected && (!hasOptions || variantId === "none" || variant !== null);
  return <section className="orders-section orders-stack" aria-label="상품 추가">
    <h3>상품 추가</h3>
    <div className="orders-two">
      <Input label="상품 검색" type="search" placeholder="상품명, 상품 코드" value={search} onChange={(event) => {
        setSearch(event.currentTarget.value); setProductId(""); setVariantId("");
      }} />
      <Select label="상품" value={selected ? productId : ""} disabled={!matches.length} onChange={(event) => {
        setProductId(event.currentTarget.value); setVariantId("");
      }}><option value="" disabled>{matches.length ? "상품을 선택하세요" : "검색 결과가 없습니다"}</option>
        {matches.map((product) => <option key={product.id} value={product.id}>{product.name} · {won(product.price)}</option>)}
      </Select>
    </div>
    {selected && hasOptions && <VariantSelect product={selected} value={variantId} onChange={setVariantId} />}
    <div className="orders-actions"><Button disabled={!canAdd || disabled} onClick={() => { if (selected && canAdd) onAdd(selected, variant); }}><Plus size={16} /> 선택 상품 추가</Button></div>
  </section>;
}

export function ReviseOrderDialog({ detail, busy, error, onClose, onSubmit }: OrderEditorProps) {
  const { catalog } = useSeller();
  const [lines, setLines] = useState<DraftLine[]>(() => detail.items.map((item) => ({
    key: item.id, label: item.productName, variantName: item.variantName, fromItemId: item.id, productId: item.productId,
    variantId: item.variantId, isCustom: item.isCustom, unitPrice: item.unitPrice, quantity: item.quantity, discount: item.discount,
    ...(item.isCustom ? { name: item.productName, customMemo: item.customMemo } : {}),
  })));
  const draftKey = useRef(0);
  const formId = useId();
  const [orderDiscount, setOrderDiscount] = useState<DiscountDraft | null>(detail.orderDiscount);
  const [paymentMethod, setPaymentMethod] = useState(detail.paymentMethod);
  const [memo, setMemo] = useState(detail.memo);
  const [reason, setReason] = useState("");
  const [settlement, setSettlement] = useState<ReviseOrderInput["settlement"] | "">("");
  const [settlementMethod, setSettlementMethod] = useState(detail.paymentMethod);
  const catalogProducts = catalog?.products ?? [];
  const products = catalogProducts.filter((product) => product.active && !product.isCustom);
  const items: ReviseLineInput[] = lines.map(({ key: _key, label: _label, variantName: _variantName, ...line }) => ({
    ...line, quantity: line.quantity ?? 0, unitPrice: line.unitPrice ?? 0, discount: resolvedDiscount(line.discount),
  }));
  let pricing: ReturnType<typeof priceOrder> | null = null;
  let pricingError = "";
  if (!lines.length) pricingError = "주문에는 상품이 하나 이상 있어야 합니다. 모든 상품을 없애려면 주문 취소를 사용하세요.";
  else if (lines.length > MAX_LINES) pricingError = `주문 품목은 ${MAX_LINES}개 이하여야 합니다.`;
  else if (lines.some((line) => line.unitPrice === null || line.quantity === null)) pricingError = "각 품목의 단가와 수량을 입력하세요.";
  else if (lines.some((line) => line.discount?.value === null) || orderDiscount?.value === null) pricingError = "할인 금액 또는 비율을 입력하세요.";
  else {
    try { pricing = priceOrder(items, resolvedDiscount(orderDiscount)); }
    catch (pricingFailure) { pricingError = errorText(pricingFailure); }
  }
  const diff = pricing ? pricing.total - detail.total : 0;
  const valid = !!pricing && (diff === 0 || !!settlement);

  function update(key: number, patch: Partial<DraftLine>) {
    setLines((previous) => previous.map((line) => line.key === key ? { ...line, ...patch } : line));
  }
  function add(line: Omit<DraftLine, "key">) {
    const key = --draftKey.current;
    setLines((previous) => previous.length < MAX_LINES ? [...previous, { ...line, key }] : previous);
  }

  return <Modal open title="판매 수정" onClose={onClose} dismissible={!busy} className="orders-dialog orders-revise tabular" footer={<>
    <Button onClick={onClose} disabled={busy}>닫기</Button><Button form={formId} type="submit" variant="primary" disabled={!valid} loading={busy}>수정 저장</Button>
  </>}>
    <form id={formId} onSubmit={(event) => {
      event.preventDefault();
      if (!valid || busy) return;
      onSubmit({ action: "revise", body: { items, orderDiscount: resolvedDiscount(orderDiscount), paymentMethod, memo, reason: reason.trim(), settlement: diff && settlement ? settlement : "unsettled", ...(diff !== 0 && settlement === "actual" ? { settlementMethod } : {}) } });
    }}>
      <fieldset disabled={busy} className="orders-fieldset orders-stack">
        <div className="orders-notice orders-revise-total" role="status">
          <span className="orders-muted">기존 금액 → 수정 후 예상 금액</span>
          <strong>{won(detail.total)} → {pricing ? won(pricing.total) : "-"}</strong>
          {pricing && <span>차액 {signedWon(diff)}</span>}
        </div>
        <section className="orders-section orders-stack" aria-label="판매 품목 수정">
          <div className="orders-spread"><h3>판매 품목</h3><Button size="sm" disabled={lines.length >= MAX_LINES} onClick={() => add({ label: "기타", variantName: null, isCustom: true, name: "", customMemo: "", unitPrice: null, quantity: 1, discount: null })}><Plus size={16} /> 기타 품목 추가</Button></div>
          <ul className="orders-records orders-revise-lines">{lines.map((line, index) => {
            const product = catalogProducts.find((entry) => entry.id === line.productId);
            const label = line.isCustom ? line.name || "기타" : line.label;
            const linePrice = pricing?.lines[index];
            return <li key={line.key} className="orders-stack">
              <div className="orders-spread orders-line-heading"><strong>{index + 1}. {label}{line.variantName && ` · ${line.variantName}`}</strong>
                <div className="orders-spread">{linePrice && <strong>{won(linePrice.net)}</strong>}<IconButton label={`${label} 삭제`} size="sm" onClick={() => setLines((previous) => previous.filter((entry) => entry.key !== line.key))}><Trash2 size={17} /></IconButton></div>
              </div>
              {line.isCustom ? <div className="orders-two">
                <Input label="기타 품목명" placeholder="기타" maxLength={60} value={line.name ?? ""} onChange={(event) => update(line.key, { name: event.currentTarget.value })} />
                <Input label="기타 메모" maxLength={200} value={line.customMemo ?? ""} onChange={(event) => update(line.key, { customMemo: event.currentTarget.value })} />
              </div> : product && (product.variants.length > 0 || line.variantId != null) && <VariantSelect product={product} value={line.variantId == null ? "none" : String(line.variantId)} snapshot={line.variantName} onChange={(value) => {
                const variant = activeVariants(product).find((entry) => String(entry.id) === value);
                update(line.key, { variantId: variant?.id ?? null, variantName: variant?.name ?? null });
              }} />}
              <div className="orders-two orders-line-inputs">
                <MoneyInput label="단가 (원)" required value={line.unitPrice} onChange={(value) => update(line.key, { unitPrice: value })} />
                <div className="ui-field"><span>수량</span><QuantityStepper label={`${label} 수량`} min={1} max={MAX_QUANTITY} value={line.quantity} onChange={(value) => update(line.key, { quantity: value })} /></div>
              </div>
              <DiscountField label="상품 할인" value={line.discount} onChange={(discount) => update(line.key, { discount })} />
            </li>;
          })}</ul>
        </section>
        <ProductPicker products={products} disabled={lines.length >= MAX_LINES} onAdd={(product, variant) => add({ label: product.name, productId: product.id, variantId: variant?.id ?? null, variantName: variant?.name ?? null, unitPrice: variant?.price ?? product.price, quantity: 1, discount: null })} />
        {lines.length >= MAX_LINES && <p className="orders-muted">주문 품목을 최대 {MAX_LINES}개까지 추가할 수 있습니다.</p>}
        <section className="orders-section orders-stack" aria-label="주문 정보 수정">
          <h3>주문 정보</h3>
          <DiscountField label="전체 할인" value={orderDiscount} onChange={setOrderDiscount} />
          <MethodSelect value={paymentMethod} onChange={setPaymentMethod} />
          <label className="ui-field">메모<textarea className="ui-input" rows={2} maxLength={500} value={memo} onChange={(event) => setMemo(event.currentTarget.value)} /></label>
          <Input label="수정 사유 (선택)" maxLength={300} value={reason} onChange={(event) => setReason(event.currentTarget.value)} />
        </section>
        {pricing && diff !== 0 && <section className="orders-section orders-stack" aria-label="차액 처리">
          <h3>차액 처리</h3>
          <div className="orders-settlement" role="radiogroup" aria-label="차액 처리 방식">{([
            ["correction", "입력 오류 정정 (실제 수납 금액이 수정 후 금액과 같음)"],
            ["actual", "실제 추가 수납/반환함"], ["unsettled", "아직 정산하지 않음"],
          ] as const).map(([value, label]) => <label key={value}><input type="radio" name={formId} value={value} checked={settlement === value} required onChange={() => setSettlement(value)} />{label}</label>)}</div>
          {settlement === "actual" && <MethodSelect label={diff > 0 ? "추가 수납 수단" : "차액 반환 수단"} value={settlementMethod} onChange={setSettlementMethod} />}
        </section>}
        <p className="orders-muted">판매와 수납 기록만 바뀝니다. 시스템은 실제 금액을 자동으로 이체하거나 반환하지 않습니다.</p>
        {pricingError && <p className="orders-alert" role="status">{pricingError}</p>}
        {error && <p className="orders-alert" role="alert">{error}</p>}
      </fieldset>
    </form>
  </Modal>;
}