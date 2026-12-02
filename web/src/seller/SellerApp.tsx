import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { BarChart3, Calculator, CircleHelp, History, Lock, Monitor, Moon, Package, Settings, ShoppingBag, Sun, Wifi, WifiOff } from "lucide-react";
import type { AuthStatus, DisplayClientInfo, PairingInfo } from "@shared/types.ts";
import { Badge, Button, ConfirmDialog, IconButton, Input, Keypad, Modal, Panel, Spinner, Toasts, type KeypadKey } from "../components/ui.tsx";
import { ApiError, api, deviceId } from "../lib/api.ts";
import { SetupGuide, setupStatus } from "./setup/SetupGuide.tsx";
import { SELLER_SHORTCUTS, shortcutsBlocked } from "./shortcuts.ts";
import { SellerProvider, useSeller } from "./store.tsx";
import "./seller.css";

const SalesPage = lazy(() => import("./pages/SalesPage.tsx"));
const routes = [
  { path: "/pos", label: "판매", icon: ShoppingBag, Page: SalesPage },
  { path: "/pos/orders", label: "판매 내역", icon: History, Page: lazy(() => import("./pages/OrdersPage.tsx")) },
  { path: "/pos/stats", label: "통계", icon: BarChart3, Page: lazy(() => import("./pages/StatsPage.tsx")) },
  { path: "/pos/settlement", label: "정산", icon: Calculator, Page: lazy(() => import("./pages/SettlementPage.tsx")) },
  { path: "/pos/products", label: "상품 관리", icon: Package, Page: lazy(() => import("./pages/ProductsPage.tsx")) },
  { path: "/pos/settings", label: "설정", icon: Settings, Page: lazy(() => import("./pages/SettingsPage.tsx")) },
];

function useTheme() {
  const { settings } = useSeller();
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const mode = settings?.seller.theme;
  const theme = mode === "dark" || mode === "light" ? mode : systemDark ? "dark" : "light";
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  return theme;
}

function PinGate({ auth }: { auth: AuthStatus }) {
  const { applyAuth } = useSeller();
  const setup = !auth.pinConfigured;
  const title = setup ? "판매자 PIN 설정" : auth.locked ? "판매자 화면 잠금 해제" : "판매자 로그인";
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const [until, setUntil] = useState(() => Date.now() + auth.retryAfter * 1000);
  const [now, setNow] = useState(Date.now);
  const retry = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (!retry) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [retry]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current || Date.now() < until || (setup && !auth.canSetup)) return;
    const pinPattern = setup ? /^\d{6,8}$/ : /^\d{4,8}$/;
    if (!pinPattern.test(pin)) { setError(setup ? "숫자 6~8자리 PIN을 입력하세요." : "PIN을 입력하세요."); return; }
    if (setup && pin !== confirmPin) { setError("PIN이 일치하지 않습니다."); return; }
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const action = setup ? "setup" : auth.locked ? "unlock" : "login";
      applyAuth(await api.post<AuthStatus>(`/api/auth/${action}`, auth.locked ? { pin } : { pin, deviceId: deviceId() }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "PIN을 확인하지 못했습니다.");
      setPin("");
      setConfirmPin("");
      if (err instanceof ApiError && (err.status === 401 || err.status === 429)) {
        const seconds = (err.details as { retryAfter?: unknown } | undefined)?.retryAfter;
        if (typeof seconds === "number" && seconds > 0) {
          const time = Date.now();
          setNow(time);
          setUntil(time + seconds * 1000);
        }
      }
    } finally { inFlight.current = false; setBusy(false); }
  };

  const press = (key: KeypadKey) => setPin((previous) => key === "clear" ? "" : key === "backspace" ? previous.slice(0, -1) : `${previous}${key}`.slice(0, 8));
  return <main className="pos-gate"><Panel className="pos-pin">
    <div className="pos-brand"><span className="pos-monogram">D</span><strong>Duet POS</strong></div>
    <h1>{title}</h1>
    {setup && !auth.canSetup ? <p>POS 서버가 실행 중인 노트북에서 먼저 판매자 PIN을 설정하세요.</p> : <form onSubmit={submit} className="pos-pin-form">
      <Input label="PIN" type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} autoFocus disabled={busy || retry > 0} onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))} />
      {setup ? <Input label="PIN 확인" type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={confirmPin} disabled={busy} onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, ""))} /> : <Keypad digitsOnly onKey={press} disabled={busy || retry > 0} />}
      {setup && <p>PIN은 숫자 6~8자리로 정하세요.</p>}
      {error && <p className="pos-error" role="alert">{error}</p>}
      {retry > 0 && <p role="status">{retry}초 뒤에 다시 시도하세요.</p>}
      <Button type="submit" variant="primary" size="lg" loading={busy} disabled={retry > 0}>{setup ? "PIN 설정" : auth.locked ? "잠금 해제" : "로그인"}</Button>
    </form>}
  </Panel></main>;
}

function readRoute() { return routes.findIndex((entry) => entry.path === location.pathname.replace(/\/$/, "")); }

type SetupSession = { sessionId: string; fetchedDisplays: DisplayClientInfo[]; phase: "pending" | "guide" | "done" };

function SellerShell() {
  const { settings, saveSettings, auth, refreshAuth, socket, displays, control, claimControl, reportError, toast } = useSeller();
  const theme = useTheme();
  const [current, setCurrent] = useState(() => Math.max(0, readRoute()));
  const [salesVisited, setSalesVisited] = useState(() => readRoute() <= 0);
  const [help, setHelp] = useState(false);
  const [claim, setClaim] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [locking, setLocking] = useState(false);
  const [themeBusy, setThemeBusy] = useState(false);
  const [setup, setSetup] = useState<SetupSession | null>(null);
  const displayRequest = useRef<{ sessionId: string; promise: Promise<DisplayClientInfo[]> } | null>(null);
  const ready = !!auth?.authenticated && !auth.locked;
  const sessionId = auth?.sessionId;
  const sessionSetup = setup?.sessionId === sessionId ? setup : null;
  const setupPhase = sessionSetup?.phase;
  const knownDisplays = displays.length > 0 ? displays : sessionSetup?.fetchedDisplays ?? [];
  const status = settings && setupStatus(settings, knownDisplays.length > 0);
  const allMet = status !== null && Object.values(status).every(Boolean);
  const shortcutsEnabled = settings?.seller.shortcutsEnabled;
  const navigate = (index: number) => {
    if (readRoute() !== index) history.pushState(null, "", routes[index].path);
    if (index === 0) setSalesVisited(true);
    setCurrent(index);
  };
  const finishSetup = useEffectEvent(() => {
    navigate(0);
    toast("준비를 마쳤습니다. 판매를 시작하세요.", "success");
  });
  useEffect(() => {
    if (!ready || !sessionId || setupPhase) return;
    if (displayRequest.current?.sessionId !== sessionId) {
      const promise = api.get<{ displays: DisplayClientInfo[]; pairing: PairingInfo | null }>("/api/displays")
        .then((result) => result.displays, () => []);
      displayRequest.current = { sessionId, promise };
    }
    let active = true;
    void displayRequest.current.promise.then((fetchedDisplays) => {
      if (active) setSetup({ sessionId, fetchedDisplays, phase: "pending" });
    });
    return () => { active = false; };
  }, [ready, sessionId, setupPhase]);
  useEffect(() => {
    if (!ready || !settings || !sessionSetup || sessionSetup.phase === "done") return;
    if (sessionSetup.phase === "pending") setSetup({ ...sessionSetup, phase: allMet ? "done" : "guide" });
    else if (allMet) {
      setSetup({ ...sessionSetup, phase: "done" });
      finishSetup();
    }
  }, [ready, settings, sessionSetup, allMet]);
  useEffect(() => {
    const update = () => {
      const index = Math.max(0, readRoute());
      if (index === 0) setSalesVisited(true);
      setCurrent(index);
    };
    addEventListener("popstate", update);
    return () => removeEventListener("popstate", update);
  }, []);
  useEffect(() => {
    if (!ready || setupPhase !== "done" || !shortcutsEnabled) return;
    const handle = (event: KeyboardEvent) => {
      if (shortcutsBlocked(event)) return;
      const match = /^Digit([1-6])$/.exec(event.code) ?? /^([1-6])$/.exec(event.key);
      if (event.altKey && match) { event.preventDefault(); navigate(Number(match[1]) - 1); }
      if (!event.altKey && event.key === "?") { event.preventDefault(); setHelp(true); }
    };
    addEventListener("keydown", handle);
    return () => removeEventListener("keydown", handle);
  }, [ready, setupPhase, shortcutsEnabled]);

  if (!auth) return <div className="boot"><Spinner label="판매자 화면을 불러오는 중" /></div>;
  if (!ready) return <PinGate key={`${auth.pinConfigured}:${auth.locked}`} auth={auth} />;
  if (!setupPhase || setupPhase === "pending" || !settings || !status) return <div className="boot"><Spinner label="판매 준비 상태를 확인하는 중" /></div>;
  if (setupPhase === "guide") return <SetupGuide key={sessionId} settings={settings} status={status} />;

  const booth = settings?.booth.boothName || "Duet POS";
  const displayConnected = displays.some((item) => item.connected);
  const controlledElsewhere = !!control?.controllerSessionId && !control.isController;
  const { Page } = routes[current];
  return <div className="pos-shell">
    <header className="pos-top">
      <div className="pos-brand">{settings?.booth.logoPath ? <img src={`/media/${settings.booth.logoPath}`} alt="" /> : <span className="pos-monogram">{Array.from(booth)[0]}</span>}<strong title={booth}>{booth}</strong></div>
      <nav className="pos-nav" aria-label="판매자 메뉴">{routes.map(({ path, label, icon: Icon }, index) => <a key={path} href={path} aria-current={index === current ? "page" : undefined} onClick={(event) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault(); navigate(index);
      }}><Icon size={17} aria-hidden="true" /><span>{label}</span></a>)}</nav>
      <div className="pos-tools">
        <div className="pos-status">
          <Badge tone={socket === "open" ? "success" : socket === "closed" ? "danger" : "warning"}>{socket === "closed" ? <WifiOff size={13} /> : <Wifi size={13} />} 서버 {socket === "open" ? "연결됨" : socket === "closed" ? "끊김" : "연결 중"}</Badge>
          <Badge tone={displayConnected ? "success" : "neutral"}><Monitor size={13} /> 구매자 디스플레이 {displayConnected ? "연결됨" : "미연결"}</Badge>
        </div>
        <IconButton label={theme === "dark" ? "밝은 테마로 변경" : "어두운 테마로 변경"} size="sm" disabled={!settings || themeBusy} onClick={() => {
          setThemeBusy(true);
          void saveSettings("seller", { theme: theme === "dark" ? "light" : "dark" }).catch(reportError).finally(() => setThemeBusy(false));
        }}>{theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}</IconButton>
        <IconButton label="판매자 화면 잠금" size="sm" disabled={locking} onClick={() => {
          setLocking(true);
          void api.post<AuthStatus>("/api/auth/lock").then(refreshAuth).catch(reportError).finally(() => setLocking(false));
        }}><Lock size={17} /></IconButton>
        <IconButton label="키보드 단축키" size="sm" onClick={() => setHelp(true)}><CircleHelp size={18} /></IconButton>
      </div>
    </header>
    {controlledElsewhere && <div className="pos-banner" role="status"><span>현재 {control.controllerLabel || "다른 기기"}에서 판매를 진행 중입니다.</span><Button size="sm" onClick={() => setClaim(true)}>이 기기로 제어권 가져오기</Button></div>}
    {socket !== "open" && <div className="pos-banner pos-offline" role="status"><WifiOff size={16} /><span>표시된 장바구니는 최신 상태가 아닐 수 있습니다. 서버에서 확인한 판매만 저장됩니다.</span></div>}
    <main className={`pos-page ${current === 0 ? "pos-page-sales" : ""}`} aria-label={routes[current].label}>
      {salesVisited && <div className="pos-sales-slot" hidden={current !== 0}>
        <Suspense fallback={<div className="pos-page-loading"><Spinner label="판매 화면을 불러오는 중" /></div>}><SalesPage active={current === 0} /></Suspense>
      </div>}
      {current !== 0 && <Suspense fallback={<div className="pos-page-loading"><Spinner label="페이지를 불러오는 중" /></div>}><Page /></Suspense>}
    </main>
    <ConfirmDialog open={claim && controlledElsewhere} title="판매 제어권 가져오기" onClose={() => setClaim(false)} confirmLabel="가져오기" loading={claiming} onConfirm={() => {
      setClaiming(true);
      void claimControl().then(() => setClaim(false)).catch(reportError).finally(() => setClaiming(false));
    }}>다른 기기의 판매 제어권을 이 기기로 가져오시겠습니까?</ConfirmDialog>
    <Modal open={help} title="키보드 단축키" onClose={() => setHelp(false)}>
      {!shortcutsEnabled && <p className="pos-shortcuts-note">설정에서 키보드 단축키를 켜세요.</p>}
      <dl className="pos-shortcuts">{SELLER_SHORTCUTS.map(({ keys, label }) => <div key={keys}><dt>{label}</dt><dd><kbd>{keys}</kbd></dd></div>)}</dl>
    </Modal>
  </div>;
}

export default function SellerApp() {
  return <SellerProvider><SellerShell /><Toasts /></SellerProvider>;
}