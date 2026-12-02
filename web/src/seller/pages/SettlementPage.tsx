import { useRef, useState } from "react";
import { ImageDown, Save } from "lucide-react";
import type { StatsResult } from "@shared/types.ts";
import { Button, Modal, MoneyInput, Panel, SegmentedControl } from "../../components/ui.tsx";
import { fullDateTime, num, signedWon, won } from "../../lib/format.ts";
import type { ReportMode, ReportTheme } from "../report/ReportLayout.tsx";
import { RangePicker, salesBasis, useStatsRange } from "../stats/range.tsx";
import { BoothMark, byCode, ExportActions, Leaders, Metric, ProductTable, ReconciliationPanel, VariantGroups } from "../stats/sections.tsx";
import { useSeller } from "../store.tsx";
import "../stats/analytics.css";

const maxCash = 100_000_000;

function Cashbox({ cash, range, onSave }: { cash: StatsResult["cash"]; range: string; onSave: () => void }) {
	const { settings, saveSettings, toast, reportError } = useSeller();
	const saved = settings?.cashbox ?? cash;
	const [draft, setDraft] = useState<{ openingFloat: number | null; countedCash: number | null }>();
	const [saving, setSaving] = useState(false);
	const openingFloat = draft ? draft.openingFloat : saved.openingFloat;
	const countedCash = draft ? draft.countedCash : saved.countedCash;
	const valid = openingFloat !== null && openingFloat <= maxCash && (countedCash === null || countedCash <= maxCash);
	const dirty = openingFloat !== saved.openingFloat || countedCash !== saved.countedCash;
	const diff = cash.drawerDiff;
	async function save() {
		if (!valid || !dirty || saving || openingFloat === null) return;
		setSaving(true);
		try {
			await saveSettings("cashbox", { openingFloat, countedCash });
			setDraft(undefined);
			onSave();
			toast("현금 시재를 저장했습니다.", "success");
		} catch (error) { reportError(error); }
		finally { setSaving(false); }
	}
	return <Panel title="현금 시재" className="analytics-panel">
		<form className="analytics-cash-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
			<MoneyInput label="초기 시재금" value={openingFloat} onChange={(value) => setDraft({ openingFloat: value, countedCash })} required disabled={saving} />
			<MoneyInput label="현금 실사 금액" value={countedCash} onChange={(value) => setDraft({ openingFloat, countedCash: value })} placeholder="미입력" disabled={saving} />
			<Button type="submit" variant="primary" disabled={!valid || !dirty} loading={saving}><Save size={17} /> 저장</Button>
		</form>
		{!valid && <p role="alert" className="analytics-negative">초기 시재금을 입력하고, 각 금액은 {won(maxCash)} 이하로 지정하세요.</p>}
		<div className="analytics-peaks"><Metric label="장부상 현금 시재" value={won(cash.expectedDrawer)} /><Metric label="차이 (실사 − 장부)" value={<span className={diff === null ? undefined : diff < 0 ? "analytics-negative" : diff > 0 ? "analytics-positive" : undefined}>{diff === null ? "미입력" : signedWon(diff)}</span>} /></div>
		<p className="analytics-note">초기 시재금은 매출에 포함하지 않습니다. 시재 입력값은 부스 공통이며, 장부상 금액은 {range}의 현금 순수납을 기준으로 계산합니다.</p>
	</Panel>;
}

function PngAction({ data, disabled }: { data: StatsResult; disabled: boolean }) {
	const { reportError, toast } = useSeller();
	const [open, setOpen] = useState(false);
	const [mode, setMode] = useState<ReportMode>("summary");
	const [theme, setTheme] = useState<ReportTheme>("light");
	const [progress, setProgress] = useState<string>();
	const running = useRef(false);
	async function run() {
		if (disabled || running.current) return;
		running.current = true;
		setProgress("보고서를 준비하는 중입니다.");
		try {
			const { exportReport } = await import("../report/exportReport.tsx");
			const pages = await exportReport(data, mode, theme, setProgress);
			setOpen(false);
			toast(`PNG 보고서 ${num(pages)}쪽의 다운로드를 시작했습니다.`, "success");
		} catch (error) { reportError(error); }
		finally { running.current = false; setProgress(undefined); }
	}
	return <>
		<Button disabled={disabled} onClick={() => setOpen(true)}><ImageDown size={17} /> PNG 보고서</Button>
		<Modal open={open} title="PNG 보고서" onClose={() => setOpen(false)} dismissible={!progress} footer={<Button variant="primary" disabled={disabled} loading={Boolean(progress)} onClick={() => void run()}><ImageDown size={17} /> PNG 다운로드</Button>}>
			<div className="analytics-panel">
				<SegmentedControl<ReportMode> label="보고서 형식" value={mode} onChange={setMode} disabled={Boolean(progress)} options={[{ value: "summary", label: "요약" }, { value: "detail", label: "상세" }]} />
				<SegmentedControl<ReportTheme> label="보고서 테마" value={theme} onChange={setTheme} disabled={Boolean(progress)} options={[{ value: "light", label: "라이트" }, { value: "dark", label: "다크" }]} />
				{progress && <p role="status" className="analytics-note">{progress}</p>}
			</div>
		</Modal>
	</>;
}

export default function SettlementPage() {
	const state = useStatsRange("settlement");
	const { data } = state;
	return <div className="analytics-page tabular">
		<header className="analytics-header"><h1>최종 정산</h1></header>
		<RangePicker state={state} />
		{data && <>
			<section className="analytics-overview" aria-label="정산 요약">
				<div className="analytics-header">
					<div className="analytics-brand"><BoothMark name={data.booth.boothName} url={data.booth.logoUrl} /><div><p>{data.booth.eventName}</p><strong>{data.booth.boothName}</strong></div></div>
					<div className="analytics-note"><div>정산 기간 · {data.range.label}</div><div>생성 시각 · {fullDateTime(data.generatedAt, data.timeZone)}</div></div>
				</div>
				<div className="analytics-total"><span>최종 순매출</span><strong>{won(data.summary.netSales)}</strong></div>
				<div className="analytics-metrics analytics-metrics-three">
					<Metric label="총 판매 건수" value={`${num(data.summary.orderCount)}건`} /><Metric label="총 판매 수량" value={num(data.summary.quantityTotal)} /><Metric label="순판매 수량" value={num(data.summary.netQuantity)} />
					<Metric label="할인 전 판매 금액" value={won(data.summary.grossSales)} /><Metric label="총 할인 금액" value={won(data.summary.discountTotal)} /><Metric label="총 환불 금액" value={won(data.summary.refundTotal)} />
					<Metric label="현금 순수납액" value={won(data.methods.find((method) => method.method === "cash")?.netAmount)} /><Metric label="계좌이체 순수납액" value={won(data.methods.find((method) => method.method === "transfer")?.netAmount)} /><Metric label="기타 상품 매출" value={won(data.custom.netSales)} />
				</div>
			</section>
			<Cashbox cash={data.cash} range={data.range.label} onSave={state.reload} />
			<div className="analytics-columns">
				<Panel title="판매량 TOP 5" className="analytics-panel"><Leaders products={data.topByQuantity} metric="quantity" /></Panel>
				<Panel title="매출 TOP 5" className="analytics-panel"><Leaders products={data.topBySales} metric="sales" /></Panel>
			</div>
			<Panel title="상품별 판매 수량·매출" className="analytics-panel"><ProductTable products={[...data.products].sort(byCode)} /></Panel>
			<Panel title="상품별 옵션 판매 수량" className="analytics-panel"><VariantGroups variants={data.variants} /></Panel>
			<ReconciliationPanel result={data.reconciliation} />
			<Panel title="보고서 및 데이터 다운로드" className="analytics-panel"><div className="analytics-actions">
				<PngAction data={data} disabled={state.busy || state.failed} /><ExportActions params={state.params} disabled={state.busy || state.failed} />
			</div></Panel>
		</>}
		<p className="analytics-note">{salesBasis}</p>
	</div>;
}