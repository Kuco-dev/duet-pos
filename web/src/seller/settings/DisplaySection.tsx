import { useEffect, useState } from "react";
import { QrCode, RefreshCw, Unplug } from "lucide-react";
import type { DisplayClientInfo, DisplaySettings, NetworkInfo, PairingInfo } from "@shared/types.ts";
import { Badge, Button, ConfirmDialog, EmptyState, Input, NumberInput, Panel, SegmentedControl, Select, Spinner, Toggle } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { fullDateTime } from "../../lib/format.ts";
import { useSeller } from "../store.tsx";
import { CopyButton, SettingsForm, useQrImage, useSettingsDraft } from "./controls.tsx";

type Connections = { displays: DisplayClientInfo[]; pairing: PairingInfo | null };
const hexColor = /^#[0-9a-fA-F]{6}$/;

export function DisplaySection({ active, display, lanEnabled, timeZone }: { active: boolean; display: DisplaySettings; lanEnabled: boolean; timeZone: string }) {
  const form = useSettingsDraft("display", display);
  const { value } = form;
  const [emptySeconds, setEmptySeconds] = useState(false);
  const valid = hexColor.test(value.bgColor) && hexColor.test(value.accentColor) && !emptySeconds && value.autoResetSeconds >= 1 && value.autoResetSeconds <= 30;
  return <>
    <DisplayConnection active={active} lanEnabled={lanEnabled} timeZone={timeZone} />
    <Panel title="구매자 화면 설정">
      <SettingsForm busy={form.busy} disabled={!form.dirty || !valid} onSave={() => void form.save()}>
        <SegmentedControl label="구매자 화면 테마" options={[{ value: "light", label: "밝게" }, { value: "dark", label: "어둡게" }] as const} value={value.theme} onChange={(theme) => form.update({ theme })} />
        <div className="settings-fields">
          <ColorField label="배경 색상" value={value.bgColor} fallback={display.bgColor} onChange={(bgColor) => form.update({ bgColor })} />
          <ColorField label="주요 색상" value={value.accentColor} fallback={display.accentColor} onChange={(accentColor) => form.update({ accentColor })} />
          <Input label="환영 문구" maxLength={80} value={value.welcomeText} onChange={(event) => form.update({ welcomeText: event.currentTarget.value })} />
          <Input label="감사 문구" maxLength={80} value={value.thanksText} onChange={(event) => form.update({ thanksText: event.currentTarget.value })} />
          <Select label="화면 전환 방식" value={value.transitionMode} onChange={(event) => form.update({ transitionMode: event.currentTarget.value as DisplaySettings["transitionMode"] })}>
            <option value="timer">지정 시간 후 대기 화면</option><option value="next_order">다음 주문 시작 시</option><option value="either">둘 중 먼저</option>
          </Select>
          <NumberInput label="자동 전환 시간 (초, 1~30)" value={emptySeconds ? null : value.autoResetSeconds} onChange={(autoResetSeconds) => { setEmptySeconds(autoResetSeconds === null); if (autoResetSeconds !== null) form.update({ autoResetSeconds }); }} />
        </div>
        {!valid && <p className="settings-error" role="status">색상은 #RRGGBB 형식, 자동 전환 시간은 1~30초로 입력하세요.</p>}
        <div className="settings-toggles">
          <Toggle label="상품 이미지 표시" checked={value.showImages} onChange={(showImages) => form.update({ showImages })} />
          <Toggle label="감사 애니메이션" checked={value.thanksAnimation} onChange={(thanksAnimation) => form.update({ thanksAnimation })} />
          <Toggle label="계좌정보 표시" checked={value.showAccountInfo} onChange={(showAccountInfo) => form.update({ showAccountInfo })} />
          <Toggle label="토스 QR 표시" checked={value.showTossQr} onChange={(showTossQr) => form.update({ showTossQr })} />
          <Toggle label="카카오페이 QR 표시" checked={value.showKakaoPayQr} onChange={(showKakaoPayQr) => form.update({ showKakaoPayQr })} />
        </div>
      </SettingsForm>
    </Panel>
    <Panel title="화면 미리보기">
      <p className="settings-note">저장한 설정과 현재 판매 상태가 미리보기에 반영됩니다.</p>
      {active && <TabletPreview />}
    </Panel>
  </>;
}

function ColorField({ label, value, fallback, onChange }: { label: string; value: string; fallback: string; onChange: (value: string) => void }) {
  return <div className="settings-color">
    <Input label={label} placeholder="#RRGGBB" maxLength={7} value={value} aria-invalid={!hexColor.test(value)} onChange={(event) => onChange(event.currentTarget.value)} />
    <Input type="color" aria-label={`${label} 선택`} value={hexColor.test(value) ? value : fallback} onChange={(event) => onChange(event.currentTarget.value)} />
  </div>;
}

function TabletPreview() {
  const [width, setWidth] = useState(0);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!frame) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame]);
  return <div ref={setFrame} className="settings-tablet">
    <iframe src="/display?preview=1" title="구매자 디스플레이 미리보기" width={960} height={600} style={{ transform: `scale(${width / 960})` }} />
  </div>;
}

export function DisplayConnection({ active, lanEnabled, timeZone }: { active: boolean; lanEnabled: boolean; timeZone: string }) {
  const { displays, socket, reportError, toast } = useSeller();
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [initialDisplays, setInitialDisplays] = useState<DisplayClientInfo[]>([]);
  const [pairing, setPairing] = useState<PairingInfo | null>(null);
  const [showPairing, setShowPairing] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [loadVersion, setLoadVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [disconnect, setDisconnect] = useState<DisplayClientInfo | null>(null);
  const [revoked, setRevoked] = useState<string[]>([]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    setLoading(true);
    void Promise.all([api.get<NetworkInfo>("/api/network"), api.get<Connections>("/api/displays")]).then(([net, connections]) => {
      if (!current) return;
      setNetwork(net);
      setInitialDisplays(connections.displays);
      setPairing(connections.pairing);
      setNow(Date.now());
    }).catch((error) => { if (current) reportError(error); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [active, loadVersion, reportError]);

  useEffect(() => {
    if (!active || !showPairing || !pairing) return;
    const expiry = Date.parse(pairing.expiresAt);
    const update = () => {
      const now = Date.now();
      setNow(now);
      if (now >= expiry) window.clearInterval(timer);
    };
    const timer = window.setInterval(update, 500);
    update();
    return () => window.clearInterval(timer);
  }, [active, pairing, showPairing]);

  const seconds = pairing ? Math.max(0, Math.ceil((Date.parse(pairing.expiresAt) - now) / 1000)) : 0;
  const qr = useQrImage(active && showPairing && seconds > 0 ? pairing?.url ?? null : null);
  const clientList = (socket === "open" ? displays : initialDisplays).filter((client) => !revoked.includes(client.sessionId));
  const viaHttps = location.protocol === "https:";
  const address = viaHttps ? `${location.origin}/display` : network?.selectedAddress ? `http://${network.selectedAddress}:${network.port}/display` : "";
  const lanReady = lanEnabled && !!address && network?.boundHost !== "127.0.0.1" && network?.boundHost !== "localhost";

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await action(); } catch (error) { reportError(error); }
    finally { setBusy(false); }
  }

  return <Panel title="구매자 디스플레이 연결">
    <div className="settings-form">
      <div className="settings-network">
        {!viaHttps && <Select label="네트워크 주소" value={network?.selectedAddress ?? ""} disabled={busy || loading || !network?.addresses.length} onChange={(event) => {
          const selected = event.currentTarget.value;
          void perform(async () => {
            setNetwork(await api.put<NetworkInfo>("/api/network/selected", { address: selected }));
            setShowPairing(false);
            setPairing(null);
            toast("주소를 선택했습니다.", "success");
          });
        }}>
          {!network?.selectedAddress && <option value="">{loading ? "주소 확인 중" : "선택할 주소가 없습니다"}</option>}
          {network?.addresses.map((item) => <option key={item.address} value={item.address}>{item.address} · {item.name}{item.recommended ? " (권장)" : ""}</option>)}
        </Select>}
        <Button disabled={busy || loading} onClick={() => setLoadVersion((version) => version + 1)}><RefreshCw size={16} />새로 고침</Button>
      </div>
      <div className="settings-actions"><strong>접속 주소</strong><code className="settings-code">{address || "사용 가능한 LAN 주소가 없습니다."}</code><CopyButton text={address} /></div>
      {!viaHttps && !lanReady && <p className="settings-note">태블릿을 연결하려면 LAN을 허용하고, 설정을 바꿨다면 POS를 다시 실행하세요.</p>}
      <div className="settings-actions"><Button variant="primary" disabled={(!viaHttps && !lanReady) || busy || loading} onClick={() => void perform(async () => {
        const next = await api.post<PairingInfo>("/api/displays/pairing");
        setNow(Date.now());
        setPairing(next);
        setShowPairing(true);
      })}><QrCode size={17} />{showPairing ? "새 연결 QR 표시" : "연결 QR 표시"}</Button>
      {showPairing && <Button onClick={() => setShowPairing(false)}>QR 숨기기</Button>}</div>
      {showPairing && pairing && <section className="settings-pairing" aria-label="연결 QR">
        <strong>구매자 디스플레이 연결용 QR (토스 송금 QR이 아닙니다)</strong>
        {seconds > 0 ? <>
          {qr.png ? <img className="settings-qr settings-pairing-qr" src={qr.png} alt="구매자 디스플레이 연결용 QR" /> : qr.failed ? <p className="settings-error">QR을 생성하지 못했습니다. 연결 코드를 입력하세요.</p> : <Spinner label="연결 QR 생성 중" />}
          <div>연결 코드 <strong className="settings-pairing-code">{pairing.code}</strong></div>
          <span>남은 시간 {Math.floor(seconds / 60)}분 {seconds % 60}초</span>
        </> : <p role="status">연결 코드가 만료되었습니다. 새 연결 QR을 표시하세요.</p>}
      </section>}
      <p className="settings-note">{viaHttps ? "인터넷 주소로 접속 중입니다. 연결 QR은 이 주소로 열리며, 태블릿은 같은 네트워크가 아니어도 연결할 수 있습니다." : "태블릿이 연결되지 않으면 같은 네트워크에 있는지 확인하세요. Windows 방화벽에서 개인 네트워크에 한해 Node.js를 허용하세요."}</p>
      <h3>연결 기기</h3>
      {clientList.length === 0 ? <EmptyState title="등록된 연결 기기가 없습니다." /> : <ul className="settings-list">{clientList.map((client) => <li key={client.sessionId}>
        <div className="settings-list-item"><strong>{client.deviceLabel}</strong><span>{client.ip ?? "IP 정보 없음"} · 마지막 접속 {fullDateTime(client.lastSeenAt, timeZone)}</span></div>
        <Badge tone={client.connected ? "success" : "neutral"}>{client.connected ? "연결 중" : "오프라인"}</Badge>
        <Button size="sm" disabled={busy} onClick={() => setDisconnect(client)}><Unplug size={16} />연결 해제</Button>
      </li>)}</ul>}
    </div>
    <ConfirmDialog open={disconnect !== null} title="디스플레이 연결 해제" onClose={() => setDisconnect(null)} danger loading={busy} confirmLabel="연결 해제" onConfirm={() => {
      const id = disconnect?.sessionId;
      if (!id) return;
      void perform(async () => {
        const next = await api.del<Pick<Connections, "displays">>(`/api/displays/${encodeURIComponent(id)}`);
        setInitialDisplays(next.displays);
        setRevoked((list) => [...list, id]);
        setDisconnect(null);
        toast("디스플레이 연결을 해제했습니다.", "success");
      });
    }}><p>{disconnect?.deviceLabel}의 연결을 해제합니다. 다시 사용하려면 새 연결 코드로 등록하세요.</p></ConfirmDialog>
  </Panel>;
}