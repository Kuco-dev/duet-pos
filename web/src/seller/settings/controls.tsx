import { useEffect, useState, type ReactNode } from "react";
import { Copy } from "lucide-react";
import type { AllSettings, SettingsGroup } from "@shared/types.ts";
import { Button } from "../../components/ui.tsx";
import { copyText } from "../../lib/format.ts";
import { qrDataUrl } from "../../lib/qr.ts";
import { useSeller } from "../store.tsx";

export const MAX_AMOUNT = 100_000_000;

export function useSettingsDraft<Group extends Exclude<SettingsGroup, "bankMap">>(group: Group, saved: AllSettings[Group]) {
  type Value = AllSettings[Group];
  const { saveSettings, reportError, toast } = useSeller();
  const [changes, setChanges] = useState<Partial<Value>>({});
  const [busy, setBusy] = useState(false);
  const value = { ...saved, ...changes };
  const keys = Object.keys(changes) as (keyof Value)[];
  const dirty = keys.some((key) => !Object.is(value[key], saved[key]));

  function update(patch: Partial<Value>) {
    setChanges((previous) => {
      const next = { ...previous, ...patch };
      for (const key of Object.keys(patch) as (keyof Value)[]) if (Object.is(next[key], saved[key])) delete next[key];
      return next;
    });
  }

  async function save() {
    if (!dirty || busy) return;
    const patch: Partial<Value> = {};
    for (const key of keys) if (!Object.is(value[key], saved[key])) patch[key] = value[key];
    setBusy(true);
    try {
      await saveSettings(group, patch);
      setChanges({});
      toast("저장했습니다.", "success");
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  }
  function reset(fields?: readonly (keyof Value)[]) {
    setChanges((previous) => {
      if (!fields) return {};
      const next = { ...previous };
      for (const field of fields) delete next[field];
      return next;
    });
  }

  return { value, update, dirty, busy, save, reset };
}

export function SettingsForm({ children, disabled, busy, onSave, label = "저장" }: { children: ReactNode; disabled?: boolean; busy: boolean; onSave: () => void; label?: string }) {
  return <form className="settings-form" onSubmit={(event) => { event.preventDefault(); if (!disabled && !busy) onSave(); }}>
    <fieldset disabled={busy}>{children}</fieldset>
    <div className="settings-actions"><Button type="submit" variant="primary" loading={busy} disabled={disabled}>{label}</Button></div>
  </form>;
}

export function CopyButton({ text, label = "복사" }: { text: string; label?: string }) {
  const { toast } = useSeller();
  return <Button size="sm" disabled={!text} onClick={async () => {
    const copied = await copyText(text);
    toast(copied ? "복사했습니다." : "복사할 수 없습니다. 텍스트를 선택해 복사하세요.", copied ? "success" : "error");
  }}><Copy size={15} />{label}</Button>;
}

export function useQrImage(text: string | null) {
  const [result, setResult] = useState<{ text: string; png?: string } | null>(null);
  useEffect(() => {
    if (!text) return;
    let current = true;
    void qrDataUrl(text).then((png) => { if (current) setResult({ text, png }); }, () => { if (current) setResult({ text }); });
    return () => { current = false; };
  }, [text]);
  return {
    png: text && result?.text === text ? result.png : undefined,
    failed: !!text && result?.text === text && !result.png,
  };
}