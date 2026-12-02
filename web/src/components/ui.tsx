import { useEffect, useId, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes } from "react";
import { Delete, LoaderCircle, X } from "lucide-react";
import { useSeller } from "../seller/store.tsx";
import "./ui.css";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
};

export function Spinner({ label = "처리 중" }: { label?: string }) {
  return <LoaderCircle className="ui-spinner" aria-label={label} role="img" size={18} />;
}

export function Button({ variant = "secondary", size = "md", loading, disabled, className = "", children, type = "button", ...props }: ButtonProps) {
  return <button {...props} type={type} disabled={disabled || loading} aria-busy={loading} className={`ui-button ui-${variant} ui-${size} ${className}`}>
    {loading && <Spinner />}{children}
  </button>;
}

export function IconButton({ label, className = "", ...props }: ButtonProps & { label: string }) {
  return <Button variant="ghost" {...props} title={label} aria-label={label} className={`ui-icon ${className}`} />;
}

export type InputProps = InputHTMLAttributes<HTMLInputElement> & { label?: string; ref?: Ref<HTMLInputElement> };

export function Input({ label, className = "", id, ...props }: InputProps) {
  const unique = useId();
  const input = <input {...props} id={id ?? unique} className={`ui-input ${className}`} />;
  return label ? <label className="ui-field" htmlFor={id ?? unique}><span>{label}</span>{input}</label> : input;
}

export type NumberInputProps = Omit<InputProps, "type" | "value" | "defaultValue" | "onChange"> & {
  value: number | null;
  onChange: (value: number | null) => void;
  grouped?: boolean;
};

export function NumberInput({ value, onChange, grouped = false, ...props }: NumberInputProps) {
  return <Input {...props} type="text" inputMode="numeric" value={value == null ? "" : grouped ? value.toLocaleString("ko-KR") : String(value)} onChange={(event) => {
    const raw = event.currentTarget.value.replace(/[,\s원]/g, "");
    if (raw === "") onChange(null);
    else if (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) onChange(Number(raw));
  }} />;
}

export function MoneyInput(props: NumberInputProps) {
  return <NumberInput {...props} grouped />;
}

export function Select({ label, id, className = "", ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  const unique = useId();
  const select = <select {...props} id={id ?? unique} className={`ui-input ${className}`} />;
  return label ? <label className="ui-field" htmlFor={id ?? unique}><span>{label}</span>{select}</label> : select;
}

export function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return <label className="ui-toggle"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.currentTarget.checked)} /><span>{label}</span></label>;
}
export const Switch = Toggle;

export function SegmentedControl<T extends string>({ label, options, value, onChange, disabled }: { label: string; options: readonly { value: T; label: ReactNode }[]; value: T | null; onChange: (value: T) => void; disabled?: boolean }) {
  return <div className="ui-segment" role="group" aria-label={label}>{options.map((option) => <Button key={option.value} variant="ghost" aria-pressed={value === option.value} disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</Button>)}</div>;
}

export type ModalProps = { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; className?: string; dismissible?: boolean };

export function Modal({ open, title, onClose, children, footer, className = "", dismissible = true }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-modal-focus]:not(:disabled)")?.focus();
    return () => { if (dialog.open) dialog.close(); };
  }, [open]);
  if (!open) return null;
  return <dialog ref={ref} className={`ui-modal ${className}`} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (dismissible) onClose(); }} onClick={(event) => { if (dismissible && event.target === event.currentTarget) onClose(); }}>
    <div className="ui-modal-frame">
      <header className="ui-modal-header"><h2 id={titleId}>{title}</h2>{dismissible && <IconButton label="닫기" onClick={onClose}><X size={20} /></IconButton>}</header>
      <div className="ui-modal-body">{children}</div>
      {footer && <footer className="ui-modal-footer">{footer}</footer>}
    </div>
  </dialog>;
}

export type ConfirmDialogProps = Omit<ModalProps, "children" | "footer"> & {
  children?: ReactNode;
  onConfirm: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  loading?: boolean;
  disabled?: boolean;
  enterConfirms?: boolean;
};

export function ConfirmDialog({ children, onConfirm, confirmLabel = "확인", cancelLabel = "취소", danger, loading, disabled, enterConfirms, ...props }: ConfirmDialogProps) {
  return <Modal {...props} dismissible={props.dismissible !== false && !loading}>
    <form className="ui-confirm" onSubmit={(event) => { event.preventDefault(); if (!loading && !disabled) onConfirm(); }}>
      {children}
      <div className="ui-actions">
        <Button onClick={props.onClose} disabled={loading} data-modal-focus={!enterConfirms ? "" : undefined}>{cancelLabel}</Button>
        <Button type="submit" variant={danger ? "danger" : "primary"} loading={loading} disabled={disabled} data-modal-focus={enterConfirms ? "" : undefined}>{confirmLabel}</Button>
      </div>
    </form>
  </Modal>;
}

export function Badge({ tone = "neutral", className = "", ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: "neutral" | "accent" | "success" | "warning" | "danger" }) {
  return <span {...props} className={`ui-badge ui-tone-${tone} ${className}`} />;
}

export function Panel({ title, className = "", children, ...props }: Omit<HTMLAttributes<HTMLElement>, "title"> & { title?: ReactNode }) {
  return <section {...props} className={`ui-panel ${className}`}>{title && <h2>{title}</h2>}{children}</section>;
}
export const Card = Panel;

export function EmptyState({ title, description, action, icon }: { title: string; description?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return <div className="ui-empty">{icon}<strong>{title}</strong>{description && <p>{description}</p>}{action}</div>;
}

export function Toasts() {
  const { toasts, dismissToast } = useSeller();
  return <div className="ui-toasts" aria-live="polite" aria-relevant="additions">{toasts.map((item) => <div key={item.id} className={`ui-toast ui-tone-${item.kind === "error" ? "danger" : item.kind}`}>
    <span>{item.text}</span><IconButton label="알림 닫기" onClick={() => dismissToast(item.id)}><X size={16} /></IconButton>
  </div>)}</div>;
}

export type KeypadKey = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "00" | "000" | "backspace" | "clear";

export function Keypad({ onKey, digitsOnly, disabled }: { onKey: (key: KeypadKey) => void; digitsOnly?: boolean; disabled?: boolean }) {
  const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
  const extra = (digitsOnly ? ["clear", "0", "backspace"] : ["00", "0", "000", "clear", "backspace"]) as KeypadKey[];
  return <div className="ui-keypad" aria-label="숫자 키패드">{[...digits, ...extra].map((key) => <Button key={key} disabled={disabled} aria-label={key === "backspace" ? "한 자리 지우기" : undefined} onClick={() => onKey(key)}>{key === "clear" ? "지우기" : key === "backspace" ? <Delete size={19} /> : key}</Button>)}</div>;
}