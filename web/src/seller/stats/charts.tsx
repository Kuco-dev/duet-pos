import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ProductStat, TimeBucket } from "@shared/types.ts";
import { EmptyState } from "../../components/ui.tsx";
import { num, won } from "../../lib/format.ts";
import { productKey } from "./sections.tsx";

const axis = { fill: "var(--text-muted)", fontSize: 12, fontVariantNumeric: "tabular-nums" };
const tooltip = { backgroundColor: "var(--surface)", color: "var(--text)", borderColor: "var(--border)", borderRadius: 6, fontVariantNumeric: "tabular-nums" };
const sales = "var(--accent)";
const quantity = "var(--success)";

export function TimeChart({ data, report = false, daily = false }: { data: TimeBucket[]; report?: boolean; daily?: boolean }) {
  if (!data.length) return <EmptyState title="표시할 판매 내역이 없습니다." />;
  const chart = <ComposedChart data={data} width={report ? 1776 : undefined} height={report ? 390 : undefined} margin={{ top: 12, right: 10, bottom: 6, left: 10 }} accessibilityLayer={!report}>
    <CartesianGrid stroke="var(--border)" vertical={false} />
    <XAxis dataKey={daily ? "key" : "label"} tick={axis} stroke="var(--border)" tickMargin={8} minTickGap={18} />
    <YAxis yAxisId="money" tick={axis} stroke="var(--border)" tickFormatter={won} width={report ? 112 : 90} />
    {!report && !daily && <YAxis yAxisId="quantity" orientation="right" tick={axis} stroke="var(--border)" tickFormatter={num} allowDecimals={false} width={42} />}
    {!report && <Tooltip contentStyle={tooltip} labelStyle={{ color: "var(--text)" }} cursor={{ fill: "var(--surface-subtle)" }} formatter={(value, name) => [name === "순판매 수량" ? `${num(Number(value))}개` : won(Number(value)), name]} />}
    {!report && !daily && <Legend wrapperStyle={{ paddingTop: 10 }} />}
    <Bar yAxisId="money" dataKey="netSales" name="순매출" fill={sales} maxBarSize={report ? 90 : 38} radius={[3, 3, 0, 0]} isAnimationActive={false} />
    {!report && !daily && <Line yAxisId="quantity" type="monotone" dataKey="quantity" name="순판매 수량" stroke={quantity} strokeWidth={2.5} dot={{ r: 3 }} isAnimationActive={false} />}
  </ComposedChart>;
  return report ? chart : <div className="analytics-chart" role="group" aria-label={daily ? "날짜별 순매출" : "시간대별 순매출 및 순판매 수량"}><ResponsiveContainer width="100%" height="100%">{chart}</ResponsiveContainer></div>;
}

export function ProductSalesChart({ products }: { products: ProductStat[] }) {
  const data = [...products].filter((product) => product.soldQty > 0).sort((left, right) => right.netSales - left.netSales).slice(0, 10).map((product) => ({ key: productKey(product), name: product.name, netSales: product.netSales }));
  const names = new Map(data.map((product) => [product.key, product.name]));
  if (!data.length) return <EmptyState title="표시할 상품 매출이 없습니다." />;
  return <div className="analytics-chart" role="group" aria-label="상품별 순매출 상위 10개" style={{ height: Math.max(210, data.length * 36 + 54) }}><ResponsiveContainer width="100%" height="100%">
    <BarChart data={data} layout="vertical" margin={{ top: 4, right: 20, bottom: 0, left: 2 }}>
      <CartesianGrid stroke="var(--border)" horizontal={false} />
      <XAxis type="number" tick={axis} stroke="var(--border)" tickFormatter={won} minTickGap={22} />
      <YAxis type="category" dataKey="key" tick={axis} stroke="var(--border)" width={108} tickFormatter={(key: string) => { const name = names.get(key) ?? ""; return name.length > 8 ? `${name.slice(0, 8)}…` : name; }} />
      <Tooltip contentStyle={tooltip} labelStyle={{ color: "var(--text)" }} cursor={{ fill: "var(--surface-subtle)" }} labelFormatter={(key) => names.get(String(key))} formatter={(value) => won(Number(value))} />
      <Bar dataKey="netSales" name="순매출" fill={sales} maxBarSize={22} radius={[0, 3, 3, 0]} isAnimationActive={false} />
    </BarChart>
  </ResponsiveContainer></div>;
}