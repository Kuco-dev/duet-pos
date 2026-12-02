import { useState } from "react";
import { Panel, Select } from "../../components/ui.tsx";
import { num, won } from "../../lib/format.ts";
import { ProductSalesChart, TimeChart } from "../stats/charts.tsx";
import { RangePicker, salesBasis, useStatsRange } from "../stats/range.tsx";
import { byCode, CustomTable, ExportActions, MethodsTable, Metric, ProductTable, ReconciliationPanel, UnsoldList, VariantGroups } from "../stats/sections.tsx";
import "../stats/analytics.css";

const sorters = {
	quantity: (left: Parameters<typeof byCode>[0], right: Parameters<typeof byCode>[0]) => right.netQty - left.netQty || byCode(left, right),
	sales: (left: Parameters<typeof byCode>[0], right: Parameters<typeof byCode>[0]) => right.netSales - left.netSales || byCode(left, right),
	code: byCode,
};

export default function StatsPage() {
	const state = useStatsRange("stats");
	const { data } = state;
	const [sort, setSort] = useState<keyof typeof sorters>("quantity");
	return <div className="analytics-page tabular">
		<header className="analytics-header"><h1>통계</h1><ExportActions params={state.params} disabled={!data || state.busy || state.failed} /></header>
		<RangePicker state={state} />
		{data && <>
			<section className="analytics-overview" aria-label="매출 요약">
				<div className="analytics-total"><span>최종 순매출</span><strong>{won(data.summary.netSales)}</strong></div>
				<div className="analytics-metrics">
					<Metric label="할인 전 판매 금액" value={won(data.summary.grossSales)} />
					<Metric label="총 할인" value={won(data.summary.discountTotal)} detail={`상품 ${won(data.summary.itemDiscountTotal)} · 전체 ${won(data.summary.orderDiscountTotal)}`} />
					<Metric label="총 환불" value={won(data.summary.refundTotal)} />
					<Metric label="판매 건수" value={`${num(data.summary.orderCount)}건`} detail={`유효 ${num(data.summary.validOrderCount)} · 취소 ${num(data.summary.cancelledCount)} · 환불 발생 ${num(data.summary.refundOrderCount)}`} />
					<Metric label="총 판매 수량" value={num(data.summary.quantityTotal)} />
					<Metric label="환불 수량" value={num(data.summary.refundedQuantity)} />
					<Metric label="순판매 수량" value={num(data.summary.netQuantity)} />
					<Metric label="평균 구매 금액" value={won(data.summary.avgOrderValue)} />
				</div>
			</section>
			<div className="analytics-columns">
				<Panel title="시간대별 매출" className="analytics-panel"><TimeChart data={data.hourly} /><div className="analytics-peaks">
					{data.peakHourBySales && <Metric label="매출이 가장 높은 시간대" value={data.peakHourBySales.label} detail={won(data.peakHourBySales.netSales)} />}
					{data.peakHourByQuantity && <Metric label="순판매 수량이 가장 많은 시간대" value={data.peakHourByQuantity.label} detail={`${num(data.peakHourByQuantity.quantity)}개`} />}
				</div></Panel>
				<Panel title="상품별 매출 TOP 10" className="analytics-panel"><ProductSalesChart products={data.products} /></Panel>
			</div>
			{data.daily.length > 1 && <Panel title="날짜별 매출" className="analytics-panel"><TimeChart data={data.daily} daily /></Panel>}
			<Panel title="결제수단별 수납" className="analytics-panel"><MethodsTable methods={data.methods} /></Panel>
			<Panel className="analytics-panel"><div className="analytics-header"><h2>상품별 판매 통계</h2><Select aria-label="상품별 통계 정렬" value={sort} onChange={(event) => setSort(event.currentTarget.value as keyof typeof sorters)}><option value="quantity">판매량순</option><option value="sales">매출순</option><option value="code">상품 번호순</option></Select></div><ProductTable products={[...data.products].sort(sorters[sort])} detailed /></Panel>
			<Panel title="판매되지 않은 상품" className="analytics-panel"><UnsoldList products={data.unsold} /></Panel>
			<Panel title="옵션별 판매 통계" className="analytics-panel"><VariantGroups variants={data.variants} /></Panel>
			<Panel title="기타 상품" className="analytics-panel"><div className="analytics-metrics">
				<Metric label="판매 수량" value={num(data.custom.soldQty)} /><Metric label="환불 수량" value={num(data.custom.refundedQty)} /><Metric label="순판매 수량" value={num(data.custom.netQty)} /><Metric label="순매출" value={won(data.custom.netSales)} />
			</div><CustomTable items={data.custom.items} /></Panel>
			<ReconciliationPanel result={data.reconciliation} />
		</>}
		<p className="analytics-note">{salesBasis}</p>
	</div>;
}