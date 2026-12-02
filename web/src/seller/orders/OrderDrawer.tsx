import { useEffect, useId, useRef, useState } from "react";
import type { CartSnapshot, OrderDetail, PaymentRecord, RevisionRecord } from "@shared/types.ts";
import { Badge, Button, Modal, Spinner } from "../../components/ui.tsx";
import { ApiError, api } from "../../lib/api.ts";
import { fullDateTime, METHOD_LABEL, num, signedWon, won } from "../../lib/format.ts";
import { useSeller } from "../store.tsx";
import { OrderActionDialog, actionLabels, type OrderAction, type SubmitOrderAction } from "./OrderActionDialog.tsx";
import { errorText, OrderBadges, settlementLabels } from "./orderUi.tsx";

const paymentSources: Record<PaymentRecord["source"], string> = {
  checkout: "판매 등록", revision: "판매 수정", refund: "환불", cancel: "주문 취소", correction: "정정", manual: "직접 기록",
};
const revisionKinds: Record<RevisionRecord["kind"], string> = {
  original: "판매 등록", edit: "판매 수정", payment_method: "결제수단 정정",
};

function OrderBreakdown({ detail, timeZone }: { detail: OrderDetail; timeZone?: string }) {
  const timeline = [
    ...detail.revisions.map((revision) => ({
      key: `revision-${revision.id}`, at: revision.createdAt, label: revisionKinds[revision.kind], reason: revision.reason,
      amounts: revision.beforeTotal === null ? won(revision.afterTotal) : `${won(revision.beforeTotal)} → ${won(revision.afterTotal)} (${signedWon(revision.diff)})`,
      settlement: [settlementLabels[revision.settlement], revision.settlementMethod && METHOD_LABEL[revision.settlementMethod]].filter(Boolean).join(" · "),
    })),
    ...detail.history.map((entry) => ({ key: `history-${entry.id}`, at: entry.at, label: entry.label, reason: entry.reason, amounts: "", settlement: "" })),
  ].sort((left, right) => left.at.localeCompare(right.at));
  const totals = [
    ["할인 전", detail.subtotal], ["상품 할인", -detail.itemDiscountTotal], ["전체 할인", -detail.orderDiscountAmount],
    ["판매 금액", detail.total], ["환불", -detail.refundedTotal], ["순매출", detail.netTotal],
  ] as const;

  return <>
    <section className="orders-section orders-stack" aria-label="판매 품목">
      <h3>판매 품목</h3>
      <table className="orders-table orders-item-table" aria-label="판매 품목">
        <thead><tr>{["상품", "단가", "수량", "금액", "할인", "판매 금액", "환불"].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{detail.items.map((item) => <tr key={item.id}>
          <td data-label="상품"><span><strong>{item.productName}</strong>{item.variantName && <small>{item.variantName}</small>}{item.customMemo && <small>{item.customMemo}</small>}</span></td>
          <td data-label="단가"><span>{won(item.unitPrice)}{item.listPrice !== null && item.listPrice !== item.unitPrice && <small>정가 {won(item.listPrice)}</small>}</span></td>
          <td data-label="수량"><span>{num(item.quantity)}{item.unitLabel}{item.piecesPerUnit > 1 && <small>구성 {num(item.piecesPerUnit)}{item.pieceLabel || "장"}</small>}</span></td>
          <td data-label="금액">{won(item.gross)}</td>
          <td data-label="할인"><span>{won(item.itemDiscount + item.orderDiscountShare)}{(item.itemDiscount > 0 || item.orderDiscountShare > 0) && <small>상품 {won(item.itemDiscount)} / 전체 {won(item.orderDiscountShare)}</small>}</span></td>
          <td data-label="판매 금액"><strong>{won(item.net)}</strong></td>
          <td data-label="환불"><span>{item.refundedQuantity > 0 ? <>{num(item.refundedQuantity)}{item.unitLabel}<small>{won(item.refundedAmount)}</small></> : "-"}</span></td>
        </tr>)}</tbody>
      </table>
      <dl className="orders-totals">{totals.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value < 0 ? signedWon(value) : won(value)}</dd></div>)}</dl>
      {detail.paymentMethod === "cash" && <dl className="orders-totals orders-meta"><div><dt>받은 금액</dt><dd>{won(detail.cashReceived)}</dd></div><div><dt>거스름돈</dt><dd>{won(detail.changeGiven)}</dd></div></dl>}
    </section>
    <section className="orders-section orders-stack" aria-label="수납 기록">
      <div className="orders-spread"><h3>수납 기록</h3><strong>순수납 {won(detail.ledgerNet)}</strong></div>
      <p className="orders-muted">판매자가 기록한 금액입니다.</p>
      {detail.ledgerDiff !== 0 && <p className="orders-alert orders-warning" role="status">수납 기록과 판매 금액이 {signedWon(detail.ledgerDiff)} 차이 납니다.</p>}
      {!detail.payments.length ? <p className="orders-muted">수납·반환 기록이 없습니다.</p> : <ul className="orders-records">{detail.payments.map((payment) => <li key={payment.id}>
        <div className={`orders-spread${payment.voidedAt ? " orders-voided" : ""}`}><strong>{payment.direction === "in" ? "수납" : "반환"} · {METHOD_LABEL[payment.method]}</strong><strong>{signedWon(payment.direction === "in" ? payment.amount : -payment.amount)}</strong></div>
        <p className={payment.voidedAt ? "orders-muted orders-voided" : "orders-muted"}>{paymentSources[payment.source]} · <time dateTime={payment.occurredAt}>{fullDateTime(payment.occurredAt, timeZone)}</time>{payment.note && ` · ${payment.note}`}</p>
        {payment.voidedAt && <Badge>무효 처리</Badge>}
      </li>)}</ul>}
    </section>
    <section className="orders-section orders-stack" aria-label="변경 이력">
      <h3>변경 이력</h3>
      {!timeline.length ? <p className="orders-muted">변경 이력이 없습니다.</p> : <ol className="orders-records">{timeline.map((entry) => <li key={entry.key}>
        <div className="orders-spread"><strong>{entry.label}</strong><time className="orders-muted" dateTime={entry.at}>{fullDateTime(entry.at, timeZone)}</time></div>
        {entry.amounts && <p>{entry.amounts}</p>}{entry.settlement && <p className="orders-muted">{entry.settlement}</p>}{entry.reason && <p className="orders-note">{entry.reason}</p>}
      </li>)}</ol>}
    </section>
  </>;
}

function ActionButton({ action, reason, onClick }: { action: OrderAction; reason?: string | null; onClick: () => void }) {
  const description = useId();
  return <div className="orders-action">
    <Button size="sm" disabled={!!reason} title={reason ?? undefined} aria-describedby={reason ? description : undefined} onClick={onClick}>{actionLabels[action]}</Button>
    {reason && <small id={description} className="orders-muted">{reason}</small>}
  </div>;
}

export function OrderDrawer({ id, timeZone, onClose, onChanged }: { id: number; timeZone?: string; onClose: () => void; onChanged: () => void }) {
  const { orderTick, socket, control, cartBusy, mutateCart, toast } = useSeller();
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [editor, setEditor] = useState<{ action: OrderAction; base: OrderDetail } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const pauseRefresh = useRef(0);
  const path = `/api/orders/${id}`;

  useEffect(() => {
    let active = true;
    const epoch = pauseRefresh.current;
    setLoading(true);
    setLoadError("");
    void api.get<OrderDetail>(path).then((next) => {
      if (active && epoch === pauseRefresh.current) setDetail((previous) => previous && previous.version > next.version ? previous : next);
    }).catch((error: unknown) => { if (active && epoch === pauseRefresh.current) setLoadError(errorText(error)); })
      .finally(() => { if (active && epoch === pauseRefresh.current) setLoading(false); });
    return () => { active = false; };
  }, [path, orderTick, refresh, socket]);

  function open(action: OrderAction) {
    if (!detail) return;
    setActionError("");
    setNotice("");
    setEditor({ action, base: detail });
  }

  const submit: SubmitOrderAction = async (request) => {
    if (!editor || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setActionError("");
    const { base } = editor;
    try {
      const version = { expectedVersion: base.version };
      if (request.action === "clone") {
        let failure: unknown;
        const cart = await mutateCart(async () => {
          try { return await api.post<CartSnapshot>(`${path}/clone`, version); }
          catch (error) { failure = error; throw error; }
        });
        if (!cart) throw failure ?? new Error("주문을 복제하지 못했습니다.");
        onChanged();
        setRefresh((value) => value + 1);
        toast("복제 요청을 처리했습니다. 장바구니의 품목과 금액을 확인하세요.", "success");
        history.pushState(null, "", "/pos");
        window.dispatchEvent(new PopStateEvent("popstate"));
        return;
      }
      const next = await api.post<OrderDetail>(`${path}/${request.action}`, { ...request.body, ...version });
      pauseRefresh.current += 1;
      setDetail((previous) => previous && previous.version > next.version ? previous : next);
      setRefresh((value) => value + 1);
      onChanged();
      setEditor(null);
      const message = request.action === "refund" ? `환불을 기록했습니다. 이번 환불 ${won(next.refundedTotal - base.refundedTotal)} · 누적 환불 ${won(next.refundedTotal)}`
        : request.action === "revise" ? `판매를 수정했습니다. 수정 후 판매 금액은 ${won(next.total)}입니다.`
        : `${actionLabels[request.action]} 작업을 저장했습니다.`;
      setNotice(message);
      toast(message, "success");
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === "ORDER_VERSION_MISMATCH") {
        pauseRefresh.current += 1;
        setDetail(null);
        setLoading(true);
        setRefresh((value) => value + 1);
        onChanged();
        setEditor(null);
        setNotice(error.message);
        toast(error.message, "error");
      } else setActionError(errorText(error));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const cancelled = detail?.status === "cancelled";
  const cloneReason = control?.controllerSessionId && !control.isController
    ? "이 기기로 판매 제어권을 가져온 뒤 다시 시도하세요." : cartBusy && !saving ? "장바구니 작업이 끝난 뒤 다시 시도하세요." : null;

  return <>
    <Modal open title={detail ? `주문 ${detail.orderNo}` : "주문 상세"} onClose={onClose} dismissible={!saving} className="orders-drawer tabular">
      <div className="orders-stack" aria-busy={loading}>
        {notice && <p className="orders-notice" role="status">{notice}</p>}
        {loadError && <div role="alert" className="orders-alert">{loadError} <Button size="sm" onClick={() => setRefresh((value) => value + 1)}>다시 시도</Button></div>}
        {!detail && loading && <div className="orders-loading"><Spinner label="주문을 불러오는 중" /></div>}
        {detail && <>
          <div className="orders-spread"><OrderBadges order={detail} /><time className="orders-muted" dateTime={detail.createdAt}>{fullDateTime(detail.createdAt, timeZone)}</time></div>
          <dl className="orders-meta orders-totals"><div><dt>결제수단</dt><dd><Badge>{METHOD_LABEL[detail.paymentMethod]}</Badge></dd></div><div><dt>메모</dt><dd className="orders-note">{detail.memo || "-"}</dd></div></dl>
          <section className="orders-section orders-stack" aria-label="주문 작업">
            <h3>주문 작업</h3>
            <div className="orders-actions">
              <ActionButton action="revise" reason={!detail.canRevise ? detail.reviseBlockedReason ?? "이 주문은 판매 수정이 불가능합니다." : null} onClick={() => open("revise")} />
              <ActionButton action="payment-method" reason={cancelled ? "취소된 주문의 결제수단은 정정할 수 없습니다." : null} onClick={() => open("payment-method")} />
              <ActionButton action="memo" onClick={() => open("memo")} />
              <ActionButton action="refund" reason={detail.canRefund ? null : cancelled ? "취소된 주문은 환불할 수 없습니다." : "환불할 수량이 없습니다."} onClick={() => open("refund")} />
              <ActionButton action="cancel" reason={detail.canCancel ? null : cancelled ? "이미 취소된 주문입니다." : "환불한 주문은 취소할 수 없습니다."} onClick={() => open("cancel")} />
              <ActionButton action="payments" onClick={() => open("payments")} />
              <ActionButton action="clone" reason={cloneReason} onClick={() => open("clone")} />
            </div>
          </section>
          <OrderBreakdown detail={detail} timeZone={timeZone} />
        </>}
      </div>
    </Modal>
    {editor && <OrderActionDialog action={editor.action} detail={editor.base} busy={saving} error={actionError} onClose={() => setEditor(null)} onSubmit={submit} />}
  </>;
}