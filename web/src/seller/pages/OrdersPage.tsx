import { useEffect, useState } from "react";
import { History } from "lucide-react";
import type { OrderListResult, OrderQuery } from "@shared/types.ts";
import { Badge, Button, EmptyState, Input, SegmentedControl, Select, Spinner } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { dateTime, METHOD_LABEL, num, STATUS_LABEL, todayLocal, won } from "../../lib/format.ts";
import { OrderDrawer } from "../orders/OrderDrawer.tsx";
import { errorText, OrderBadges } from "../orders/orderUi.tsx";
import { useSeller } from "../store.tsx";
import "../orders/orders.css";

const PAGE_SIZE = 50;
const ranges = [
	{ value: "today", label: "오늘" }, { value: "yesterday", label: "어제" },
	{ value: "all", label: "전체" }, { value: "custom", label: "기간 지정" },
] as const;

function OrdersList({ query, timeZone, onSelect }: {
	query: string; timeZone?: string; onSelect: (id: number) => void;
}) {
	const [result, setResult] = useState<OrderListResult | null>(null);
	const [request, setRequest] = useState({ offset: 0 });
	const [busy, setBusy] = useState(true);
	const [error, setError] = useState("");

	useEffect(() => {
		let active = true;
		setBusy(true);
		setError("");
		void api.get<OrderListResult>(`/api/orders?${query}&limit=${PAGE_SIZE}&offset=${request.offset}`).then((next) => {
			if (active) setResult((previous) => request.offset && previous
				? { ...next, orders: [...previous.orders, ...next.orders.filter((order) => !previous.orders.some((old) => old.id === order.id))] }
				: next);
		}).catch((err: unknown) => { if (active) setError(errorText(err)); })
			.finally(() => { if (active) setBusy(false); });
		return () => { active = false; };
	}, [query, request]);

	return <section className="orders-stack" aria-label="주문 목록" aria-busy={busy}>
		{result && <p className="orders-muted">검색 결과 {num(result.total)}건</p>}
		{error && <div className="orders-alert" role="alert">{error} <Button size="sm" onClick={() => setRequest({ ...request })}>다시 시도</Button></div>}
		{!result && busy && <div className="orders-loading"><Spinner label="판매 내역을 불러오는 중" /></div>}
		{result && result.orders.length === 0 && !error && <EmptyState icon={<History size={24} />} title="판매 내역이 없습니다." description="다른 날짜나 검색 조건을 선택하세요." />}
		{!!result?.orders.length && <table className="orders-table orders-list-table" aria-label="판매 내역">
			<thead><tr>{["주문 번호", "판매 시각", "상품", "수량", "결제수단", "상태", "할인", "최종 금액"].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
			<tbody>{result.orders.map((order) => <tr key={order.id} onClick={() => onSelect(order.id)}>
				<td data-label="주문 번호"><Button size="sm" variant="ghost" className="orders-link" aria-haspopup="dialog" onClick={(event) => { event.stopPropagation(); onSelect(order.id); }}>{order.orderNo}</Button></td>
				<td data-label="판매 시각"><time dateTime={order.createdAt}>{dateTime(order.createdAt, timeZone)}</time></td>
				<td data-label="상품">{order.itemsPreview}</td>
				<td data-label="수량">{num(order.quantityTotal)}</td>
				<td data-label="결제수단"><Badge>{METHOD_LABEL[order.paymentMethod]}</Badge></td>
				<td data-label="상태"><OrderBadges order={order} /></td>
				<td data-label="할인">{won(order.discountTotal)}</td>
				<td data-label="최종 금액"><span className="orders-cell-total">{(order.refundedQuantity > 0 || order.status === "cancelled") && <del className="orders-muted">{won(order.total)}</del>}<strong>{won(order.netTotal)}</strong></span></td>
			</tr>)}</tbody>
		</table>}
		{result && (result.orders.length < result.total || (busy && request.offset > 0)) && !error && <div className="orders-more">
			<Button loading={busy} onClick={() => { setBusy(true); setRequest(({ offset }) => ({ offset: offset + PAGE_SIZE })); }}>더 보기</Button>
		</div>}
	</section>;
}

export default function OrdersPage() {
	const { settings, orderTick, socket } = useSeller();
	const timeZone = settings?.booth.timeZone;
	const today = todayLocal(timeZone);
	const yesterdayDate = new Date(`${today}T00:00:00Z`);
	yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
	const yesterday = yesterdayDate.toISOString().slice(0, 10);
	const [search, setSearch] = useState("");
	const [searchQuery, setSearchQuery] = useState("");
	const [range, setRange] = useState<(typeof ranges)[number]["value"]>("today");
	const [from, setFrom] = useState(today);
	const [to, setTo] = useState(today);
	const [method, setMethod] = useState<NonNullable<OrderQuery["method"]> | "">("");
	const [status, setStatus] = useState<NonNullable<OrderQuery["status"]> | "">("");
	const [sort, setSort] = useState<NonNullable<OrderQuery["sort"]>>("newest");
	const [selected, setSelected] = useState<number | null>(null);
	const [refresh, setRefresh] = useState(0);

	useEffect(() => {
		const timer = window.setTimeout(() => setSearchQuery(search.trim()), 250);
		return () => window.clearTimeout(timer);
	}, [search]);

	const params = new URLSearchParams({ sort });
	if (searchQuery) params.set("q", searchQuery);
	if (method) params.set("method", method);
	if (status) params.set("status", status);
	const first = range === "today" ? today : range === "yesterday" ? yesterday : range === "custom" ? from : "";
	const last = range === "custom" ? to : first;
	if (first) params.set("from", first);
	if (last) params.set("to", last);
	const query = params.toString();

	return <div className="orders-page tabular">
		<header className="orders-filters">
			<h1>판매 내역</h1>
			<div className="orders-filter-grid">
				<Input label="검색" placeholder="주문 번호, 상품명, 메모" type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
				<Select label="결제수단" value={method} onChange={(event) => setMethod(event.currentTarget.value as typeof method)}><option value="">전체</option><option value="cash">현금</option><option value="transfer">계좌이체</option></Select>
				<Select label="상태" value={status} onChange={(event) => setStatus(event.currentTarget.value as typeof status)}><option value="">전체</option>{Object.entries(STATUS_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}<option value="edited">수정됨</option></Select>
				<Select label="정렬" value={sort} onChange={(event) => setSort(event.currentTarget.value as typeof sort)}><option value="newest">최신순</option><option value="oldest">오래된순</option><option value="amount_desc">금액 높은순</option><option value="amount_asc">금액 낮은순</option></Select>
			</div>
			<div className="orders-date-filter">
				<SegmentedControl label="조회 기간" options={ranges} value={range} onChange={setRange} />
				{range === "custom" && <div className="orders-two"><Input label="시작일" type="date" value={from} onChange={(event) => setFrom(event.currentTarget.value)} /><Input label="종료일" type="date" value={to} onChange={(event) => setTo(event.currentTarget.value)} /></div>}
			</div>
		</header>
		{first && last && first > last ? <p className="orders-alert" role="alert">종료일은 시작일과 같거나 이후여야 합니다.</p> : <OrdersList key={`${query}:${orderTick}:${refresh}:${socket === "open"}`} query={query} timeZone={timeZone} onSelect={setSelected} />}
		{selected !== null && <OrderDrawer key={selected} id={selected} timeZone={timeZone} onClose={() => setSelected(null)} onChanged={() => setRefresh((value) => value + 1)} />}
	</div>;
}