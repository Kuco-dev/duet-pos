import { useEffect, useRef, useState, type FormEvent } from "react";
import { Maximize, X } from "lucide-react";
import type { DisplayState } from "@shared/types.ts";
import { api, ApiError } from "../lib/api.ts";
import { LiveSocket } from "../lib/socket.ts";
import { Brand, CartView, ThanksView, displayTheme } from "./DisplayView.tsx";
import { useDisplayPower } from "./useDisplayPower.ts";
import "./display.css";

type Session = { paired: boolean; deviceLabel: string | null };
type SessionStatus = "checking" | "unpaired" | "paired";

const defaultBranding: DisplayState["branding"] = {
  boothName: "구매자 디스플레이",
  eventName: "",
  logoUrl: null,
  welcomeText: "어서 오세요.",
  thanksText: "구매해 주셔서 감사합니다.",
  theme: "dark",
  bgColor: "#0d1017",
  accentColor: "#5cc8ff",
  showImages: false,
  thanksAnimation: true,
};

const errorMessage = (error: unknown) =>
  error instanceof ApiError ? error.message : "요청을 처리하지 못했습니다. 다시 시도해 주세요.";

async function startSession(pairCode: string | null): Promise<Session> {
  if (pairCode === null) return api.get<Session>("/api/display/session");
  try {
    return await api.post<Session>("/api/display/pair", { code: pairCode });
  } finally {
    const url = new URL(location.href);
    url.searchParams.delete("pair");
    history.replaceState(history.state, "", url);
  }
}

export default function DisplayApp() {
  const [params] = useState(() => new URLSearchParams(location.search));
  const preview = params.get("preview") === "1";
  const initialSession = useRef<Promise<Session> | null>(null);
  const [session, setSession] = useState<SessionStatus>("checking");
  const [state, setState] = useState<DisplayState | null>(null);
  const [branding, setBranding] = useState(defaultBranding);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const power = useDisplayPower(!preview);

  useEffect(() => {
    if (preview) return;
    let active = true;
    initialSession.current ??= startSession(params.get("pair"));
    void initialSession.current.then(
      (result) => { if (active) setSession(result.paired ? "paired" : "unpaired"); },
      (failure: unknown) => {
        if (!active) return;
        setError(errorMessage(failure));
        setSession("unpaired");
      },
    );
    return () => { active = false; };
  }, [params, preview]);

  useEffect(() => {
    if (!preview) return;
    let active = true;
    let pending = false;
    async function poll() {
      if (pending) return;
      pending = true;
      try {
        const snapshot = await api.get<DisplayState>("/api/display/state");
        if (!active) return;
        setState(snapshot);
        setBranding(snapshot.branding);
        setError("");
      } catch (failure) {
        if (!active) return;
        setState(null);
        setError(errorMessage(failure));
      } finally {
        pending = false;
      }
    }
    const firstPoll = window.setTimeout(() => void poll(), 0);
    const interval = window.setInterval(() => void poll(), 1000);
    return () => {
      active = false;
      window.clearTimeout(firstPoll);
      window.clearInterval(interval);
    };
  }, [preview]);

  useEffect(() => {
    if (preview || session !== "paired") return;
    let active = true;
    let open = false;
    let lastSeq = -1;
    const socket = new LiveSocket("/ws/display", (message) => {
      if (!active || !open) return;
      if (message.type === "hello") {
        lastSeq = -1;
        setState(null);
      } else if (message.type === "display.state" && message.state.seq > lastSeq) {
        lastSeq = message.state.seq;
        setState(message.state);
        setBranding(message.state.branding);
      }
    }, (status, { closeCode }) => {
      if (!active) return;
      open = status === "open";
      if (open) lastSeq = -1;
      setState(null);
      if (closeCode === 4001) {
        setCode("");
        setError("연결이 해제되었습니다. 연결 코드를 다시 입력하세요.");
        setSession("unpaired");
      }
    });
    return () => {
      active = false;
      socket.close();
    };
  }, [preview, session]);

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || !/^\d{6}$/.test(code)) return;
    setSubmitting(true);
    setError("");
    try {
      const result = await api.post<Session>("/api/display/pair", { code });
      if (result.paired) setSession("paired");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSubmitting(false);
    }
  }

  const pairing = !preview && session === "unpaired";
  const cart = !pairing && state?.mode === "cart" ? state.cart : null;
  const thanks = !pairing && state?.mode === "thanks" ? state.thanks : null;
  const currentBranding = state?.branding ?? branding;
  const connectionText = preview ? (error || (!state ? "미리보기를 불러오는 중입니다." : "")) :
    session === "checking" ? "연결을 확인하고 있습니다." :
    session === "paired" && !state ? "서버에 다시 연결하는 중입니다" : "";

  return (
    <main className="display-root" style={displayTheme(currentBranding)}>
      {preview && <span className="display-preview">미리보기</span>}
      {pairing ? (
        <section className="display-center display-enter" key="pairing">
          <form className="display-pair" onSubmit={(event) => void pair(event)}>
            <p className="display-label">구매자 디스플레이</p>
            <h1>디스플레이 연결</h1>
            <p>판매자 화면의 설정 &gt; 구매자 디스플레이에서 연결 QR을 스캔하거나 6자리 코드를 입력하세요.</p>
            <label htmlFor="display-pair-code">연결 코드</label>
            <input id="display-pair-code" type="text" inputMode="numeric" autoComplete="one-time-code"
              maxLength={6} placeholder="000000" value={code} disabled={submitting}
              onChange={(event) => setCode(event.target.value.replace(/[^0-9]/g, "").slice(0, 6))} />
            {error && <p className="display-pair-error" role="alert">{error}</p>}
            <button className="display-primary" disabled={submitting || code.length !== 6}>
              {submitting ? "연결하는 중입니다" : "연결하기"}
            </button>
          </form>
        </section>
      ) : cart ? (
        <CartView key="cart" cart={cart} branding={currentBranding} />
      ) : thanks ? (
        <ThanksView key={thanks.thanksId} thanks={thanks} branding={currentBranding} />
      ) : (
        <section className="display-idle display-enter" key="idle">
          <div className="display-center">
            <Brand branding={currentBranding} />
            <p className="display-welcome">{currentBranding.welcomeText}</p>
          </div>
          <div className="display-idle-bar">
            <span className="display-connection" role="status">{connectionText}</span>
            {power.canFullscreen && !power.fullscreen && (
              <button className="display-action" type="button" onClick={power.enterFullscreen}>
                <Maximize aria-hidden="true" /> 전체 화면
              </button>
            )}
          </div>
        </section>
      )}
      {power.showTip && (
        <aside className="display-tip">
          <span>화면이 꺼지지 않도록 태블릿 설정에서 화면 자동 꺼짐 시간을 늘리거나 '사용 안 함'으로 바꾸세요.</span>
          <button type="button" className="display-action" aria-label="안내 닫기" title="안내 닫기" onClick={power.dismissTip}>
            <X aria-hidden="true" />
          </button>
        </aside>
      )}
    </main>
  );
}