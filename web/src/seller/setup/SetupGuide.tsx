import { useState } from "react";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import type { AllSettings } from "@shared/types.ts";
import { isValidAccountNo, normalizeAccountNo } from "@shared/toss.ts";
import { Badge, Button, NumberInput, Panel } from "../../components/ui.tsx";
import { AccountSection } from "../settings/AccountSection.tsx";
import { DisplayConnection } from "../settings/DisplaySection.tsx";
import { useSeller } from "../store.tsx";
import "../settings/settings.css";
import "./setupGuide.css";

const steps = [
  { id: "pin", title: "판매자 PIN 설정", subtitle: "처음 한 번만", instructions: "판매자 PIN을 설정했습니다. 다른 기기에서도 같은 PIN으로 로그인합니다." },
  { id: "account", title: "송금 계좌 등록", subtitle: "계좌이체 판매에 필요", instructions: "토스 앱에서 저장한 송금 QR 이미지를 올리면 은행과 계좌번호가 자동으로 채워집니다. 예금주를 확인하고 저장하세요. 직접 입력해도 됩니다." },
  { id: "kakaopay", title: "카카오페이 송금 QR 등록", subtitle: "구매자 화면에 함께 표시", instructions: "카카오페이 앱에서 저장한 송금 QR 이미지를 올리세요. 카카오페이 QR에는 금액이 들어가지 않으므로 구매자가 금액을 직접 입력합니다." },
  { id: "autolock", title: "자동 잠금 시간 설정", subtitle: "자리를 비울 때를 대비", instructions: "일정 시간 동안 사용하지 않으면 판매자 화면이 잠깁니다. 인터넷으로 접속할 수 있게 열어 두었다면 꼭 설정하세요." },
  { id: "display", title: "구매자 디스플레이 연결", subtitle: "태블릿 한 대 이상", instructions: "태블릿 카메라로 연결 QR을 스캔하거나, 태블릿 브라우저에서 접속 주소를 열고 6자리 코드를 입력하세요. 한 번 연결하면 다음부터는 자동으로 연결됩니다." },
] as const;

type StepId = (typeof steps)[number]["id"];
type PaymentStep = "account" | "kakaopay";

export function setupStatus(settings: AllSettings, hasDisplay: boolean): Record<StepId, boolean> {
  const { account, security } = settings;
  return {
    pin: true,
    account: !!account.tossBank.trim() && isValidAccountNo(normalizeAccountNo(account.accountNo)) && !!account.holder.trim(),
    kakaopay: !!account.kakaoPayQrPath,
    autolock: security.autoLockMinutes > 0,
    display: hasDisplay,
  };
}

function AutoLockForm() {
  const { saveSettings, toast, reportError } = useSeller();
  const [minutes, setMinutes] = useState<number | null>(10);
  const [busy, setBusy] = useState(false);
  const valid = minutes !== null && Number.isInteger(minutes) && minutes >= 1 && minutes <= 240;
  return <form className="setup-lock-form" onSubmit={async (event) => {
    event.preventDefault();
    if (!valid || minutes === null || busy) return;
    setBusy(true);
    try {
      await saveSettings("security", { autoLockMinutes: minutes });
      toast("저장했습니다.", "success");
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  }}>
    <NumberInput label="자동 잠금 시간 (1~240분)" value={minutes} onChange={setMinutes} disabled={busy} aria-invalid={minutes !== null && !valid} />
    <Button type="submit" variant="primary" loading={busy} disabled={!valid}>저장</Button>
  </form>;
}

function DisplaySetup({ settings }: { settings: AllSettings }) {
  const { saveSettings, toast, reportError } = useSeller();
  const [busy, setBusy] = useState(false);
  const { lanEnabled } = settings.security;
  return <>
    {location.protocol !== "https:" && !lanEnabled && <div className="settings-actions">
      <Button loading={busy} onClick={async () => {
        setBusy(true);
        try {
          await saveSettings("security", { lanEnabled: true });
          toast("LAN 접속을 허용했습니다. 태블릿을 연결하려면 POS를 다시 실행하세요.", "success");
        } catch (error) { reportError(error); }
        finally { setBusy(false); }
      }}>LAN 접속 허용</Button>
    </div>}
    <DisplayConnection active lanEnabled={lanEnabled} timeZone={settings.booth.timeZone} />
  </>;
}

export function SetupGuide({ settings, status }: { settings: AllSettings; status: ReturnType<typeof setupStatus> }) {
  const [payment, setPayment] = useState<PaymentStep | null>(null);
  const [displayOpen, setDisplayOpen] = useState(false);
  const completed = steps.filter(({ id }) => status[id]).length;
  const displayOnly = !status.display && completed === steps.length - 1;

  return <main className="setup-guide" aria-labelledby="setup-title">
    <header className="setup-top"><div className="pos-brand"><span className="pos-monogram">D</span><strong>Duet POS</strong></div></header>
    <Panel className="setup-intro" aria-labelledby="setup-title">
      <h1 id="setup-title">판매를 시작하기 전에 준비해 주세요</h1>
      <p>아래 항목을 모두 마치면 판매 화면으로 자동으로 넘어갑니다. 완료된 항목은 바로 체크됩니다.</p>
      <p className="setup-progress" role="status">{steps.length}개 중 {completed}개 완료</p>
    </Panel>
    {steps.map(({ id, title, subtitle, instructions }, index) => {
      const done = status[id];
      const stepTitle = `setup-${id}-title`;
      const controlsId = `setup-${id}-controls`;
      const paymentStep = id === "account" || id === "kakaopay";
      const expanded = paymentStep ? payment === id : displayOpen || displayOnly;
      return <Panel key={id} className="setup-step" aria-labelledby={stepTitle} data-step={id} data-done={done}>
        <div className="setup-step-heading">
          <span className="setup-step-marker" role="img" aria-label={done ? "완료" : `${index + 1}단계`}>
            {done ? <Check size={18} aria-hidden="true" /> : index + 1}
          </span>
          <div><h2 id={stepTitle}>{title}</h2><p className="setup-subtitle">{subtitle}</p></div>
          {done && <Badge tone="accent">완료</Badge>}
        </div>
        <p className="setup-instructions">{instructions}</p>
        {!done && id === "autolock" && <AutoLockForm />}
        {!done && (paymentStep || id === "display") && <>
          {!(id === "display" && displayOnly) && <Button aria-expanded={expanded} aria-controls={controlsId} onClick={() => {
            if (paymentStep) setPayment(expanded ? null : id);
            else setDisplayOpen(!expanded);
          }}>
            {expanded ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
            {expanded ? "설정 닫기" : "설정 열기"}
          </Button>}
          <div className="settings-section setup-settings" id={controlsId} hidden={!expanded}>
            {expanded && (paymentStep ? <AccountSection account={settings.account} bankMap={settings.bankMap} /> : <DisplaySetup settings={settings} />)}
          </div>
        </>}
      </Panel>;
    })}
  </main>;
}