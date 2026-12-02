import { useState } from "react";
import { MAX_ORDER_TOTAL, refundValue } from "@shared/money.ts";
import type { CancelInput, MemoInput, OrderDetail, PaymentMethodChangeInput, PaymentRecordInput, RefundInput, ReviseOrderInput } from "@shared/types.ts";
import { Button, Input, Modal, MoneyInput, Select } from "../../components/ui.tsx";
import { num, won } from "../../lib/format.ts";
import { MethodSelect, QuantityStepper } from "./orderUi.tsx";
import { ReviseOrderDialog } from "./ReviseOrderDialog.tsx";

type OrderActionBodies = { revise: ReviseOrderInput; "payment-method": PaymentMethodChangeInput; memo: MemoInput; refund: RefundInput; cancel: CancelInput; payments: PaymentRecordInput };
export type OrderAction = keyof OrderActionBodies | "clone";
type OrderRequest = { [Action in keyof OrderActionBodies]: { action: Action; body: Omit<OrderActionBodies[Action], "expectedVersion"> } }[keyof OrderActionBodies] | { action: "clone" };
export type SubmitOrderAction = (request: OrderRequest) => void;

export const actionLabels: Record<OrderAction, string> = {
  revise: "판매 수정", "payment-method": "결제수단 정정", memo: "메모 수정", refund: "환불", cancel: "주문 취소", payments: "수납 기록 추가", clone: "주문 복제 후 신규 판매",
};

export type OrderEditorProps = { detail: OrderDetail; busy: boolean; error: string; onClose: () => void; onSubmit: SubmitOrderAction };

export function OrderActionDialog({ action, ...props }: OrderEditorProps & { action: OrderAction }) {
  if (action === "revise") return <ReviseOrderDialog {...props} />;
  return <RecordActionDialog action={action} {...props} />;
}

function RecordActionDialog({ action, detail, busy, error, onClose, onSubmit }: OrderEditorProps & { action: Exclude<OrderAction, "revise"> }) {
  const [reason, setReason] = useState("");
  const [memo, setMemo] = useState(detail.memo);
  const [paymentMethod, setPaymentMethod] = useState(detail.paymentMethod);
  const [refundMethod, setRefundMethod] = useState<RefundInput["returnMethod"]>(detail.paymentMethod);
  const [cancelMode, setCancelMode] = useState<CancelInput["returnMethod"] | "">("");
  const [direction, setDirection] = useState<PaymentRecordInput["direction"]>(detail.ledgerDiff > 0 ? "out" : "in");
  const [amount, setAmount] = useState<number | null>(Math.abs(detail.ledgerDiff) || null);
  const [full, setFull] = useState(false);
  const [quantities, setQuantities] = useState<Record<number, number | null>>({});
  const remaining = detail.items.filter((item) => item.quantity > item.refundedQuantity);
  const requested = remaining.map((item) => ({ item, quantity: full ? item.quantity - item.refundedQuantity : quantities[item.id] ?? 0 }));
  const estimate = requested.reduce((total, { item, quantity }) => total + refundValue(item.net, item.quantity, item.refundedQuantity, quantity), 0);
  const refundItems = requested.filter(({ quantity }) => quantity > 0).map(({ item, quantity }) => ({ orderItemId: item.id, quantity }));
  const reasonRequired = action === "refund" || action === "cancel" || action === "payments";
  const amountError = action === "payments" && amount !== null && (amount > MAX_ORDER_TOTAL ? "금액이 허용 범위를 초과했습니다." : direction === "out" && detail.ledgerNet - amount < 0 ? "반환 금액이 수납 금액을 초과합니다." : direction === "in" && detail.ledgerNet + amount < 0 ? "기록 후 순수납 금액은 0원 이상이어야 합니다." : "");
  const invalid = (reasonRequired && !reason.trim()) || (action === "payment-method" && paymentMethod === detail.paymentMethod)
    || (action === "refund" && refundItems.length === 0) || (action === "cancel" && !cancelMode) || (action === "payments" && (!amount || !!amountError));

  function submit() {
    if (invalid || busy) return;
    switch (action) {
      case "payment-method": onSubmit({ action, body: { paymentMethod, reason: reason.trim() } }); break;
      case "memo": onSubmit({ action, body: { memo } }); break;
      case "refund": onSubmit({ action, body: { returnMethod: refundMethod, reason: reason.trim(), ...(full ? { full: true } : { items: refundItems }) } }); break;
      case "cancel": if (cancelMode) onSubmit({ action, body: { returnMethod: cancelMode, reason: reason.trim() } }); break;
      case "payments": if (amount) onSubmit({ action, body: { method: paymentMethod, direction, amount, reason: reason.trim() } }); break;
      case "clone": onSubmit({ action }); break;
    }
  }

  return <Modal open title={actionLabels[action]} onClose={onClose} dismissible={!busy} className="orders-dialog tabular">
    <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <fieldset disabled={busy} className="orders-fieldset orders-stack">
        {action === "payment-method" && <MethodSelect value={paymentMethod} onChange={setPaymentMethod} />}
        {action === "memo" && <label className="ui-field">메모<textarea className="ui-input" data-modal-focus="" rows={4} maxLength={500} value={memo} onChange={(event) => setMemo(event.currentTarget.value)} /></label>}
        {action === "refund" && <>
          <Button aria-pressed={full} onClick={() => setFull(!full)}>{full ? "수량 직접 선택" : "전체 환불"}</Button>
          <ul className="orders-records">{remaining.map((item) => {
            const label = `${item.productName}${item.variantName ? ` · ${item.variantName}` : ""}`;
            const available = item.quantity - item.refundedQuantity;
            return <li key={item.id} className="orders-quantity-row"><div><strong>{label}</strong><p className="orders-muted">환불 가능 {num(available)}{item.unitLabel}</p></div>
              {full ? <strong>{num(available)}{item.unitLabel}</strong> : <QuantityStepper label={`${label} 환불 수량`} min={0} max={available} value={quantities[item.id] === undefined ? 0 : quantities[item.id]} onChange={(value) => setQuantities((previous) => ({ ...previous, [item.id]: value }))} />}
            </li>;
          })}</ul>
          <p className="orders-notice orders-spread"><span>예상 환불 금액</span><strong>{won(estimate)}</strong></p>
          <Select label="반환 방법" value={refundMethod} onChange={(event) => setRefundMethod(event.currentTarget.value as RefundInput["returnMethod"])}><option value="cash">현금</option><option value="transfer">계좌이체</option><option value="none">반환 없음</option></Select>
        </>}
        {action === "cancel" && <>
          <p className="orders-muted">현재 순수납 기록은 {won(detail.ledgerNet)}입니다.</p>
          <Select label="처리 방식" required value={cancelMode} onChange={(event) => setCancelMode(event.currentTarget.value as typeof cancelMode)}>
            <option value="" disabled>선택하세요</option><option value="cash">현금으로 반환</option><option value="transfer">계좌이체로 반환</option><option value="void">입력 오류(실제 수납 없음)</option>{detail.ledgerNet === 0 && <option value="none">반환 없음</option>}
          </Select>
          {cancelMode === "void" && <p className="orders-muted">기존 수납·반환 기록을 무효 처리합니다.</p>}
        </>}
        {action === "payments" && <>
          <Select label="구분" value={direction} onChange={(event) => setDirection(event.currentTarget.value as typeof direction)}><option value="in">수납</option><option value="out">반환</option></Select>
          <div className="orders-two"><MethodSelect label="수단" value={paymentMethod} onChange={setPaymentMethod} /><MoneyInput label="금액 (원)" required value={amount} onChange={setAmount} /></div>
          {amountError && <p className="orders-alert" role="alert">{amountError}</p>}
        </>}
        {(reasonRequired || action === "payment-method") && <Input label={reasonRequired ? "사유" : "사유 (선택)"} required={reasonRequired} maxLength={300} value={reason} onChange={(event) => setReason(event.currentTarget.value)} />}
        {reasonRequired && <p className="orders-muted">이 작업은 기록만 남기며 실제 금액을 이체하거나 반환하지 않습니다.</p>}
        {action === "clone" && <p>복제 가능한 품목을 현재 장바구니에 추가합니다. 기존 장바구니는 유지됩니다. 등록 상품은 현재 정가를 적용하고 비활성 상품과 원주문의 할인은 제외합니다.</p>}
        {error && <p className="orders-alert" role="alert">{error}</p>}
        <div className="ui-actions"><Button onClick={onClose}>닫기</Button><Button type="submit" variant={action === "refund" || action === "cancel" ? "danger" : "primary"} disabled={invalid} loading={busy}>{action === "clone" ? "장바구니에 추가" : action === "cancel" ? "주문 취소" : action === "refund" ? "환불 기록" : "저장"}</Button></div>
      </fieldset>
    </form>
  </Modal>;
}