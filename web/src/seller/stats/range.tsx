import { useEffect, useEffectEvent, useState } from "react";
import type { StatsQuery, StatsResult } from "@shared/types.ts";
import { Button, EmptyState, Input, SegmentedControl, Spinner } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { todayLocal } from "../../lib/format.ts";
import { useSeller } from "../store.tsx";

const ranges = [
  { value: "today", label: "오늘" }, { value: "yesterday", label: "어제" },
  { value: "all", label: "전체 기간" }, { value: "custom", label: "기간 지정" },
] as const;

export const salesBasis = "모든 금액은 주문 발생 시각 기준으로 집계하며, 이후 수정·환불도 원래 주문의 날짜에 반영합니다.";

export function statsParams({ range, from, to }: StatsQuery) {
  const params = new URLSearchParams({ range });
  if (range === "custom" && from && to) { params.set("from", from); params.set("to", to); }
  return params.toString();
}

function readRange(key: string): StatsQuery {
  const today = todayLocal();
  const fallback: StatsQuery = { range: "today", from: today, to: today };
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as StatsQuery | null;
    if (saved && ranges.some((option) => option.value === saved.range)) return { ...fallback, ...saved };
  } catch { /* Storage can be unavailable in private browsing. */ }
  return fallback;
}

export function useStatsRange(page: "stats" | "settlement") {
  const { orderTick, reportError } = useSeller();
  const key = `pos:${page}:range`;
  const [query, setQuery] = useState(() => readRange(key));
  const [refresh, setRefresh] = useState(0);
  const [settledTick, setSettledTick] = useState(orderTick);
  const [result, setResult] = useState<{ params: string; data: StatsResult }>();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(true);
  const params = statsParams(query);
  const valid = query.range !== "custom" || Boolean(query.from && query.to && query.from <= query.to);
  const notifyError = useEffectEvent(reportError);

  useEffect(() => {
    try { sessionStorage.setItem(key, JSON.stringify(query)); } catch { /* Keep the current selection in memory. */ }
  }, [key, query]);

  useEffect(() => {
    if (orderTick === settledTick) return;
    const timer = setTimeout(() => setSettledTick(orderTick), 500);
    return () => clearTimeout(timer);
  }, [orderTick, settledTick]);

  useEffect(() => {
    if (!valid) return;
    let current = true;
    setBusy(true);
    setFailure(undefined);
    void api.get<StatsResult>(`/api/stats?${params}`).then((data) => {
      if (current) setResult({ params, data });
    }).catch((error: unknown) => {
      if (current) { setFailure(params); notifyError(error); }
    }).finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [params, valid, refresh, settledTick]);

  const data = valid && result?.params === params ? result.data : undefined;
  return { query, setQuery, params, data, busy, failed: failure === params, valid, reload: () => setRefresh((value) => value + 1) };
}

export function RangePicker({ state }: { state: ReturnType<typeof useStatsRange> }) {
  const { query, setQuery, data, valid, busy, failed, reload } = state;
  return <div className="analytics-range">
    <SegmentedControl label="조회 기간" options={ranges} value={query.range} onChange={(range) => setQuery({ ...query, range })} />
    {query.range === "custom" && <div className="analytics-dates">
      <Input label="시작일" type="date" value={query.from ?? ""} max={query.to || undefined} onChange={(event) => setQuery({ ...query, from: event.currentTarget.value })} />
      <Input label="종료일" type="date" value={query.to ?? ""} min={query.from || undefined} onChange={(event) => setQuery({ ...query, to: event.currentTarget.value })} />
    </div>}
    {!valid && <p role="alert" className="analytics-negative">시작일과 종료일을 올바른 순서로 지정하세요.</p>}
    {data && <div className="analytics-range-status" aria-live="polite"><strong>{data.range.label}</strong>{busy && <Spinner label="통계 갱신 중" />}{failed && <><span>최신 통계를 불러오지 못했습니다.</span><Button size="sm" onClick={reload}>다시 시도</Button></>}</div>}
    {valid && !data && (failed ? <EmptyState title="통계를 불러오지 못했습니다." action={<Button onClick={reload}>다시 시도</Button>} /> : <p className="analytics-range-status" role="status"><Spinner /> 통계를 불러오는 중입니다.</p>)}
  </div>;
}