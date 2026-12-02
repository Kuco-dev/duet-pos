import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Download, FileSpreadsheet } from "lucide-react";
import type { CustomItemStat, MethodStat, ProductStat, Reconciliation, VariantStat } from "@shared/types.ts";
import { Badge, Button, EmptyState, Modal, Panel } from "../../components/ui.tsx";
import { download } from "../../lib/api.ts";
import { METHOD_LABEL, num, pct, signedWon, won } from "../../lib/format.ts";
import { useSeller } from "../store.tsx";

export const ledgerNote = "판매자가 기록한 수납 금액입니다. 실제 계좌 입금 내역과 대조하세요.";
export const productKey = (product: ProductStat) => product.isCustom ? "custom" : String(product.productId ?? product.name);
const codeOrder = new Intl.Collator("ko-KR", { numeric: true });
export const byCode = (left: ProductStat, right: ProductStat) => Number(left.isCustom) - Number(right.isCustom) || codeOrder.compare(left.code ?? "\uffff", right.code ?? "\uffff") || codeOrder.compare(left.name, right.name);

export function Metric({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return <div className="analytics-metric"><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</div>;
}

export function Table({ label, heads, rows, text = [0] }: { label: string; heads: string[]; rows: { key: string; cells: ReactNode[] }[]; text?: number[] }) {
  if (!rows.length) return <EmptyState title="표시할 내역이 없습니다." />;
  return <div className="analytics-table-scroll" role="region" aria-label={label} tabIndex={0}>
    <table aria-label={label} className="analytics-table"><thead><tr>{heads.map((head, column) => <th scope="col" key={head} className={text.includes(column) ? "analytics-text" : undefined}>{head}</th>)}</tr></thead>
      <tbody>{rows.map((row) => <tr key={row.key}>{row.cells.map((cell, column) => <td key={heads[column]} className={text.includes(column) ? "analytics-text" : undefined}>{cell}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

function Share({ ratio }: { ratio: number }) {
  return <span className="analytics-share"><span aria-hidden="true"><i style={{ width: `${Math.min(1, Math.max(0, ratio)) * 100}%` }} /></span>{pct(ratio)}</span>;
}

export function ProductTable({ products, detailed = false, offset = 0 }: { products: ProductStat[]; detailed?: boolean; offset?: number }) {
  return <Table label="상품별 판매 통계" text={[1, 2]} heads={["순위", "상품 번호", "상품명", "판매 수량", "환불 수량", "순판매 수량", ...(detailed ? ["할인", "환불", "순매출", "비중"] : ["순매출"])]} rows={products.map((product, index) => ({
    key: productKey(product), cells: [offset + index + 1, product.code ?? "-", <>{product.name}{product.active && !product.isCustom && product.soldQty === 0 && <Badge className="analytics-unsold-badge">미판매</Badge>}</>, num(product.soldQty), num(product.refundedQty), <>{num(product.netQty)}{product.netPieces !== product.netQty && <small className="analytics-pieces">구성 {num(product.netPieces)}{product.pieceLabel}</small>}</>, ...(detailed ? [won(product.discount), won(product.refunded), won(product.netSales), <Share ratio={product.share} />] : [won(product.netSales)])],
  }))} />;
}

export function groupVariants(variants: VariantStat[]) {
  const groups = new Map<string, { key: string; name: string; rows: VariantStat[] }>();
  for (const variant of variants) {
    const key = String(variant.productId ?? variant.productName);
    const group = groups.get(key);
    if (group) group.rows.push(variant);
    else groups.set(key, { key, name: variant.productName, rows: [variant] });
  }
  return [...groups.values()];
}

export function VariantTable({ variants, name }: { variants: VariantStat[]; name: string }) {
  return <Table label={`${name} 옵션`} heads={["옵션", "순판매 수량", "순매출", "수량 비중"]} rows={variants.map((variant) => ({ key: String(variant.variantId ?? "none"), cells: [variant.variantName, num(variant.netQty), won(variant.netSales), <Share ratio={variant.shareInProduct} />] }))} />;
}

export function VariantGroups({ variants }: { variants: VariantStat[] }) {
  return variants.length ? <div className="analytics-groups">{groupVariants(variants).map((group) => <div key={group.key}><h3>{group.name}</h3><VariantTable name={group.name} variants={group.rows} /></div>)}</div> : <EmptyState title="옵션별 판매 내역이 없습니다." />;
}

export function UnsoldList({ products }: { products: ProductStat[] }) {
  return products.length ? <ul className="analytics-unsold">{[...products].sort(byCode).map((product) => <li key={productKey(product)}><span>{product.code}</span> {product.name}</li>)}</ul> : <EmptyState title="판매되지 않은 활성 상품이 없습니다." />;
}

export function CustomTable({ items }: { items: CustomItemStat[] }) {
  return <Table label="기타 상품 내역" heads={["상품명", "판매 수량", "환불 수량", "순판매 수량", "순매출"]} rows={items.map((item) => ({ key: item.name, cells: [item.name, num(item.soldQty), num(item.refundedQty), num(item.netQty), won(item.netSales)] }))} />;
}

export function MethodsTable({ methods }: { methods: MethodStat[] }) {
  return <><Table label="결제수단별 수납" heads={["결제수단", "판매 건수", "수납액", "반환액", "순수납액"]} rows={methods.map((method) => ({ key: method.method, cells: [METHOD_LABEL[method.method], num(method.orderCount), won(method.inAmount), won(method.outAmount), won(method.netAmount)] }))} /><p className="analytics-note">{ledgerNote}</p></>;
}

export function Verification({ result }: { result: Reconciliation }) {
  const status = (matches: boolean) => <Badge tone={matches ? "success" : "danger"}>{matches ? <Check size={14} /> : <AlertTriangle size={14} />}{matches ? "주문별 합계와 일치" : "주문별 합계와 불일치"}</Badge>;
  return <div className="analytics-metrics analytics-metrics-three">
    <Metric label="주문별" value={won(result.orderNetTotal)} detail="비교 기준" />
    <Metric label="상품별" value={won(result.productNetTotal)} detail={status(result.ordersMatchProducts)} />
    <Metric label="결제수단별 순수납" value={won(result.ledgerNetTotal)} detail={status(result.ledgerMatchesOrders)} />
  </div>;
}

export function Differences({ diffs, hideOrderNo = false }: { diffs: Reconciliation["diffs"]; hideOrderNo?: boolean }) {
  return diffs.length ? <Table label="주문별 차액" text={hideOrderNo ? [3] : [0, 4]} heads={[...(hideOrderNo ? [] : ["주문 번호"]), "주문 순매출", "장부 순수납", "차액", "사유"]} rows={diffs.map((diff) => ({ key: String(diff.orderId), cells: [...(hideOrderNo ? [] : [diff.orderNo]), won(diff.netTotal), won(diff.ledgerNet), <strong className="analytics-negative">{signedWon(diff.diff)}</strong>, diff.reasons.join(" · ")] }))} /> : <p className="analytics-note">주문별 수납 차액이 없습니다.</p>;
}

export function Leaders({ products, metric }: { products: ProductStat[]; metric: "quantity" | "sales" }) {
  return products.length ? <ol className="analytics-leaders">{products.map((product, index) => <li key={productKey(product)}><span className="analytics-rank">{String(index + 1).padStart(2, "0")}</span><span>{product.name}</span><strong>{metric === "sales" ? won(product.netSales) : `${num(product.netQty)}${product.unitLabel}`}</strong></li>)}</ol> : <EmptyState title="순위에 표시할 상품이 없습니다." />;
}

export function BoothMark({ name, url }: { name: string; url: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  return url && failed !== url ? <img className="analytics-mark" src={url} alt={`${name} 로고`} onError={() => setFailed(url)} /> : <span className="analytics-mark" aria-hidden="true">{Array.from(name.trim() || "POS").slice(0, 2).join("")}</span>;
}

const csvKinds = [
  ["orders", "전체 판매 내역"], ["order-items", "주문별 상품 상세"], ["products", "상품별 통계"],
  ["variants", "옵션별 통계"], ["methods", "결제수단별 통계"], ["custom", "기타 상품 내역"],
  ["discounts", "할인 내역"], ["refunds", "환불 내역"], ["revisions", "주문 변경 이력"],
] as const;

export function ExportActions({ params, disabled }: { params: string; disabled?: boolean }) {
  const { reportError } = useSeller();
  const [csvOpen, setCsvOpen] = useState(false);
  const [pending, setPending] = useState<string>();
  useEffect(() => { setCsvOpen(false); }, [params]);
  async function run(kind: string) {
    const excel = kind === "xlsx";
    setPending(kind);
    try {
      await download(`/api/exports/${excel ? "xlsx" : `csv/${kind}`}?${params}`, excel ? "settlement.xlsx" : `${kind}.csv`);
      setCsvOpen(false);
    } catch (error) { reportError(error); }
    finally { setPending(undefined); }
  }
  return <div className="analytics-actions">
    <Button disabled={disabled || Boolean(pending)} loading={pending === "xlsx"} onClick={() => void run("xlsx")}><FileSpreadsheet size={17} /> Excel</Button>
    <Button disabled={disabled || Boolean(pending)} onClick={() => setCsvOpen(true)}><Download size={17} /> CSV</Button>
    <Modal open={csvOpen} title="CSV 다운로드" onClose={() => setCsvOpen(false)} dismissible={!pending}>
      <div className="analytics-csv">{csvKinds.map(([kind, label]) => <Button key={kind} disabled={disabled || Boolean(pending)} loading={pending === kind} onClick={() => void run(kind)}><Download size={16} />{label}</Button>)}</div>
    </Modal>
  </div>;
}

export function ReconciliationPanel({ result }: { result: Reconciliation }) {
  return <Panel title="정산 검증" className="analytics-panel"><Verification result={result} /><Differences diffs={result.diffs} /></Panel>;
}