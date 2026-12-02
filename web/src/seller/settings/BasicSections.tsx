import { useState } from "react";
import { Trash2 } from "lucide-react";
import type { AuthStatus, BoothSettings, CashboxSettings, PaymentMethod, SecuritySettings, SellerSettings, ThemeMode } from "@shared/types.ts";
import { IconButton, Input, MoneyInput, NumberInput, Panel, Select, Toggle } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { SELLER_SHORTCUTS } from "../shortcuts.ts";
import { useSeller } from "../store.tsx";
import { MAX_AMOUNT, SettingsForm, useSettingsDraft } from "./controls.tsx";

const zones = [
  ["Asia/Seoul", "서울 (Asia/Seoul)"], ["Asia/Tokyo", "도쿄"], ["Asia/Taipei", "타이베이"],
  ["Asia/Singapore", "싱가포르"], ["Europe/London", "런던"], ["America/Los_Angeles", "로스앤젤레스"],
  ["America/New_York", "뉴욕"], ["UTC", "협정 세계시 (UTC)"],
];

export function BoothSection({ booth, seller }: { booth: BoothSettings; seller: SellerSettings }) {
  const { reloadSettings, reportError, toast } = useSeller();
  const form = useSettingsDraft("booth", booth);
  const theme = useSettingsDraft("seller", seller);
  const [logoBusy, setLogoBusy] = useState(false);
  async function changeLogo(file?: File) {
    setLogoBusy(true);
    try {
      if (file) await api.upload("/api/settings/logo", file);
      else await api.del("/api/settings/logo");
      await reloadSettings();
      toast(file ? "로고를 저장했습니다." : "로고를 제거했습니다.", "success");
    } catch (error) { reportError(error); }
    finally { setLogoBusy(false); }
  }
  return <>
    <Panel title="일반">
      <SettingsForm busy={form.busy} disabled={!form.dirty || !form.value.boothName.trim() || logoBusy} onSave={() => void form.save()}>
        <div className="settings-fields">
          <Input label="부스 이름" required maxLength={40} value={form.value.boothName} onChange={(event) => form.update({ boothName: event.currentTarget.value })} />
          <Input label="행사 이름" maxLength={60} value={form.value.eventName} onChange={(event) => form.update({ eventName: event.currentTarget.value })} />
          <Select label="시간대" value={form.value.timeZone} onChange={(event) => form.update({ timeZone: event.currentTarget.value })}>
            {!zones.some(([zone]) => zone === form.value.timeZone) && <option value={form.value.timeZone}>{form.value.timeZone}</option>}
            {zones.map(([zone, label]) => <option key={zone} value={zone}>{label}</option>)}
          </Select>
        </div>
      </SettingsForm>
      <div className="settings-media">
        {booth.logoPath && <img className="settings-logo" src={`/media/${booth.logoPath}`} alt="부스 로고 미리보기" />}
        <Input label="로고 업로드" type="file" accept="image/*" disabled={logoBusy || form.busy} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void changeLogo(file);
          event.currentTarget.value = "";
        }} />
        <IconButton label="로고 제거" disabled={!booth.logoPath || logoBusy || form.busy} onClick={() => void changeLogo()}><Trash2 size={17} /></IconButton>
      </div>
    </Panel>
    <Panel title="판매자 화면 테마">
      <SettingsForm busy={theme.busy} disabled={!theme.dirty} onSave={() => void theme.save()}>
        <Select label="테마" value={theme.value.theme} onChange={(event) => theme.update({ theme: event.currentTarget.value as ThemeMode })}>
          <option value="system">시스템 설정 따르기</option><option value="light">밝게</option><option value="dark">어둡게</option>
        </Select>
      </SettingsForm>
    </Panel>
  </>;
}

export function SalesSection({ seller }: { seller: SellerSettings }) {
  const form = useSettingsDraft("seller", seller);
  return <>
    <Panel title="판매">
      <SettingsForm busy={form.busy} disabled={!form.dirty} onSave={() => void form.save()}>
        <Select label="기본 결제수단" value={form.value.defaultPaymentMethod ?? ""} onChange={(event) => form.update({ defaultPaymentMethod: (event.currentTarget.value || null) as PaymentMethod | null })}>
          <option value="">없음</option><option value="cash">현금</option><option value="transfer">계좌이체</option>
        </Select>
        <div className="settings-toggles">
          <Toggle label="상품 이미지 표시" checked={form.value.showImages} onChange={(showImages) => form.update({ showImages })} />
          <Toggle label="판매 완료 전 확인 창" checked={form.value.confirmCheckout} onChange={(confirmCheckout) => form.update({ confirmCheckout })} />
          <Toggle label="키보드 단축키 사용" checked={form.value.shortcutsEnabled} onChange={(shortcutsEnabled) => form.update({ shortcutsEnabled })} />
        </div>
      </SettingsForm>
    </Panel>
    <Panel title="키보드 단축키"><dl className="settings-shortcuts">{SELLER_SHORTCUTS.map(({ keys, label }) => <div key={keys}><dt>{label}</dt><dd><kbd>{keys}</kbd></dd></div>)}</dl></Panel>
  </>;
}

export function SecuritySection({ security }: { security: SecuritySettings }) {
  const form = useSettingsDraft("security", security);
  const [minutes, setMinutes] = useState<number | null | undefined>();
  const autoLock = minutes === undefined ? form.value.autoLockMinutes : minutes;
  const { applyAuth, refreshAuth, reportError, toast } = useSeller();
  const [pins, setPins] = useState({ currentPin: "", newPin: "", confirm: "" });
  const [busy, setBusy] = useState(false);
  const newPinValid = /^\d{6,8}$/.test(pins.newPin);
  const valid = /^\d{4,8}$/.test(pins.currentPin) && newPinValid && pins.newPin === pins.confirm;
  async function changePin() {
    setBusy(true);
    try {
      applyAuth(await api.post<AuthStatus>("/api/auth/change-pin", { currentPin: pins.currentPin, newPin: pins.newPin }));
      setPins({ currentPin: "", newPin: "", confirm: "" });
      toast("PIN을 변경했습니다.", "success");
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  }
  return <>
    <Panel title="보안">
      <SettingsForm busy={form.busy} disabled={!form.dirty || autoLock === null || autoLock > 240} onSave={() => void form.save().then(() => refreshAuth()).catch(reportError)}>
        <NumberInput label="자동 잠금 시간 (분, 0 = 사용 안 함)" value={autoLock} onChange={(value) => { setMinutes(value === null ? null : undefined); if (value !== null) form.update({ autoLockMinutes: value }); }} />
        <Toggle label="LAN 접속 허용" checked={form.value.lanEnabled} onChange={(lanEnabled) => form.update({ lanEnabled })} />
        <p className="settings-note">끄면 이 노트북에서만 접속할 수 있으며, POS를 다시 실행한 뒤 적용됩니다. 태블릿과 스마트폰을 연결하려면 LAN 접속을 허용하세요.</p>
        <p className="settings-note">개인 핫스팟 또는 신뢰할 수 있는 공유기를 사용하세요. 행사장 공용 Wi-Fi 사용은 권장하지 않습니다.</p>
        <p className="settings-note">인터넷으로 접속할 수 있게 열어 두었다면 자동 잠금 시간을 설정하고 PIN을 6자리 이상으로 바꾸세요.</p>
      </SettingsForm>
    </Panel>
    <Panel title="PIN 변경">
      <p className="settings-note">새 PIN은 숫자 6~8자리입니다. 변경하면 다른 판매자 기기에서 로그아웃됩니다.</p>
      <SettingsForm busy={busy} disabled={!valid} onSave={() => void changePin()} label="PIN 변경">
        <div className="settings-fields">
          {([ ["currentPin", "현재 PIN", "current-password"], ["newPin", "새 PIN", "new-password"], ["confirm", "새 PIN 확인", "new-password"] ] as const).map(([key, label, autoComplete]) => <Input key={key} label={label} type="password" inputMode="numeric" autoComplete={autoComplete} maxLength={8} value={pins[key]} onChange={(event) => setPins({ ...pins, [key]: event.currentTarget.value })} />)}
        </div>
        {pins.newPin && !newPinValid && <p className="settings-error" role="status">새 PIN은 숫자 6~8자리여야 합니다.</p>}
        {pins.confirm && pins.confirm !== pins.newPin && <p className="settings-error" role="status">새 PIN이 일치하지 않습니다.</p>}
      </SettingsForm>
    </Panel>
  </>;
}

export function CashboxSection({ cashbox }: { cashbox: CashboxSettings }) {
  const form = useSettingsDraft("cashbox", cashbox);
  const [emptyOpening, setEmptyOpening] = useState(false);
  return <Panel title="현금 시재">
    <SettingsForm busy={form.busy} disabled={!form.dirty || emptyOpening || form.value.openingFloat > MAX_AMOUNT || (form.value.countedCash ?? 0) > MAX_AMOUNT} onSave={() => void form.save()}>
      <div className="settings-fields">
        <MoneyInput label="초기 시재금 (원)" value={emptyOpening ? null : form.value.openingFloat} onChange={(openingFloat) => { setEmptyOpening(openingFloat === null); if (openingFloat !== null) form.update({ openingFloat }); }} />
        <MoneyInput label="현금 실사 금액 (원)" value={form.value.countedCash} onChange={(countedCash) => form.update({ countedCash })} />
      </div>
      <p className="settings-note">실사 금액을 비워 두면 정산에 미입력으로 표시됩니다.</p>
    </SettingsForm>
  </Panel>;
}