import { Minus, Plus } from "lucide-react";
import type { OrderSummary, PaymentMethod, RevisionSettlement } from "@shared/types.ts";
import { Badge, IconButton, NumberInput, Select } from "../../components/ui.tsx";
import { METHOD_LABEL, STATUS_LABEL } from "../../lib/format.ts";

export const settlementLabels: Record<RevisionSettlement, string> = {
  none: "", correction: "입력 오류 정정", actual: "실제 수납·반환", unsettled: "미정산",
};

export function MethodSelect({ value, onChange, label = "결제수단" }: {
  value: PaymentMethod; onChange: (value: PaymentMethod) => void; label?: string;
}) {
  return <Select label={label} value={value} onChange={(event) => onChange(event.currentTarget.value as PaymentMethod)}>
    <option value="cash">{METHOD_LABEL.cash}</option><option value="transfer">{METHOD_LABEL.transfer}</option>
  </Select>;
}

export function QuantityStepper({ label, value, min, max, onChange }: {
  label: string; value: number | null; min: number; max: number; onChange: (value: number | null) => void;
}) {
  return <div className="orders-stepper" role="group" aria-label={label}>
    <IconButton size="sm" label={`${label} 줄이기`} disabled={(value ?? min) <= min} onClick={() => onChange(Math.max(min, (value ?? min) - 1))}><Minus size={16} /></IconButton>
    <NumberInput aria-label={label} value={value} onChange={(next) => onChange(next === null ? null : Math.min(max, Math.max(min, next)))} />
    <IconButton size="sm" label={`${label} 늘리기`} disabled={(value ?? min) >= max} onClick={() => onChange(Math.min(max, value === null && min > 0 ? min : (value ?? min) + 1))}><Plus size={16} /></IconButton>
  </div>;
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "요청을 처리하지 못했습니다. 다시 시도하세요.";
}

export function OrderBadges({ order }: { order: OrderSummary }) {
  const tone = { completed: "success", partially_refunded: "warning", refunded: "neutral", cancelled: "danger" } as const;
  return <span className="orders-badges"><Badge tone={tone[order.displayStatus]}>{STATUS_LABEL[order.displayStatus]}</Badge>{order.edited && <Badge tone="accent">수정됨</Badge>}</span>;
}