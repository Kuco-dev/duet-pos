import type { ReactNode } from "react";
import type { StatsResult } from "@shared/types.ts";
import { fullDateTime, num, won } from "../../lib/format.ts";
import { TimeChart } from "../stats/charts.tsx";
import { salesBasis } from "../stats/range.tsx";
import { BoothMark, byCode, CustomTable, Differences, groupVariants, Leaders, MethodsTable, Metric, ProductTable, Table, UnsoldList, VariantTable, Verification } from "../stats/sections.tsx";
import "./report.css";

export type ReportMode = "summary" | "detail";
export type ReportTheme = "light" | "dark";
type Block = { key: string; title: string; content: ReactNode };

function chunks<Item>(items: Item[], size = 12) {
  if (!items.length) return [[] as Item[]];
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

function tableBlocks<Item>(key: string, title: string, items: Item[], content: (rows: Item[], index: number) => ReactNode, size = 12): Block[] {
  return chunks(items, size).map((rows, index) => ({ key: `${key}-${index}`, title: index ? `${title} (계속)` : title, content: content(rows, index) }));
}

export function reportBlocks(data: StatsResult, mode: ReportMode): Block[] {
  const { summary, methods, reconciliation } = data;
  const blocks: Block[] = [
    { key: "summary", title: "매출 요약", content: <>
      <div className="report-total"><span>최종 순매출</span><strong>{won(summary.netSales)}</strong></div>
      <div className="analytics-metrics report-metrics">
        <Metric label="총 판매 수량" value={num(summary.quantityTotal)} /><Metric label="총 판매 건수" value={`${num(summary.orderCount)}건`} />
        <Metric label="총 할인 금액" value={won(summary.discountTotal)} /><Metric label="총 환불 금액" value={won(summary.refundTotal)} />
        <Metric label="현금 순수납액" value={won(methods.find((method) => method.method === "cash")?.netAmount)} />
        <Metric label="계좌이체 순수납액" value={won(methods.find((method) => method.method === "transfer")?.netAmount)} />
      </div>
    </> },
    { key: "leaders", title: "인기 상품", content: <div className="report-leaders"><div><h3>판매량 TOP 5</h3><Leaders products={data.topByQuantity} metric="quantity" /></div><div><h3>매출 TOP 5</h3><Leaders products={data.topBySales} metric="sales" /></div></div> },
    { key: "hourly-chart", title: "시간대별 순매출", content: <TimeChart data={data.hourly} report /> },
  ];
  if (mode === "summary") return blocks;
  return [...blocks,
    ...tableBlocks("products", "전체 상품 판매 통계", [...data.products].sort(byCode), (products, index) => <ProductTable products={products} detailed offset={index * 12} />),
    ...tableBlocks("custom", "기타 상품 세부 내역", data.custom.items, (items) => <CustomTable items={items} />),
    ...(data.variants.length ? groupVariants(data.variants).flatMap((group) => tableBlocks(`variants-${group.key}`, `상품별 옵션 판매 수량 · ${group.name}`, group.rows, (variants) => <VariantTable variants={variants} name={group.name} />)) : [{ key: "variants", title: "상품별 옵션 판매 수량", content: <p>옵션별 판매 내역이 없습니다.</p> }]),
    ...tableBlocks("unsold", "판매되지 않은 상품", [...data.unsold].sort(byCode), (products) => <UnsoldList products={products} />),
    ...tableBlocks("hourly", "시간대별 통계", data.hourly, (buckets) => <Table label="시간대별 통계" heads={["시간대", "판매 건수", "순판매 수량", "순매출"]} rows={buckets.map((bucket) => ({ key: bucket.key, cells: [bucket.label, num(bucket.orderCount), num(bucket.quantity), won(bucket.netSales)] }))} />, 24),
    { key: "methods", title: "수납 및 반환 요약", content: <MethodsTable methods={methods} /> },
    { key: "verification", title: "정산 검증 결과", content: <Verification result={reconciliation} /> },
    ...tableBlocks("diffs", "수납 차액 및 사유", reconciliation.diffs, (diffs) => <Differences diffs={diffs} hideOrderNo />),
  ];
}

export function ReportLayout({ data, mode, theme, blocks, page, logoUrl }: { data: StatsResult; mode: ReportMode; theme: ReportTheme; blocks: Block[]; page?: number; logoUrl: string | null }) {
  return <article className={`pos-report pos-report-${theme}`}>
    <header className="report-header"><div className="analytics-brand"><BoothMark name={data.booth.boothName} url={logoUrl} /><div><p>{data.booth.eventName}</p><h1>{data.booth.boothName}</h1></div></div><div className="report-meta"><h2>{mode === "summary" ? "요약 정산 보고서" : "상세 정산 보고서"}</h2><p>정산 기간 · {data.range.label}</p><p>생성 시각 · {fullDateTime(data.generatedAt, data.timeZone)}</p></div></header>
    {blocks.map((block) => <section className="report-block" key={block.key}><h2>{block.title}</h2>{block.content}</section>)}
    <footer className="report-footer"><span>{salesBasis}</span>{page !== undefined && <strong>{page}쪽</strong>}</footer>
  </article>;
}