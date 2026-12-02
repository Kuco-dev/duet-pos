import { useEffect, useState } from "react";

const tipKey = "pos.display.wake-tip-dismissed";

export function useDisplayPower(enabled: boolean) {
  const [fullscreen, setFullscreen] = useState(() => Boolean(document.fullscreenElement));
  const [showTip, setShowTip] = useState(false);
  const canFullscreen = enabled && document.fullscreenEnabled === true &&
    typeof document.documentElement.requestFullscreen === "function";

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let interacted = false;
    let pending = false;
    let lock: WakeLockSentinel | null = null;
    let dismissed = false;
    try { dismissed = localStorage.getItem(tipKey) === "1"; } catch { /* storage unavailable */ }
    const supported = window.isSecureContext && typeof navigator.wakeLock?.request === "function";
    if (!supported && !dismissed) setShowTip(true);

    async function acquire() {
      if (!interacted || !supported || pending || (lock && !lock.released) || document.visibilityState !== "visible") return;
      pending = true;
      try {
        const acquired = await navigator.wakeLock.request("screen");
        if (active) lock = acquired;
        else void acquired.release().catch(() => {});
      } catch {
        try { dismissed ||= localStorage.getItem(tipKey) === "1"; } catch { /* storage unavailable */ }
        if (active && !dismissed && document.visibilityState === "visible") setShowTip(true);
      } finally {
        pending = false;
      }
    }

    function onInteraction() {
      if (interacted) return;
      interacted = true;
      void acquire();
    }

    function onFullscreen() {
      setFullscreen(Boolean(document.fullscreenElement));
    }

    window.addEventListener("pointerdown", onInteraction);
    window.addEventListener("keydown", onInteraction);
    document.addEventListener("visibilitychange", acquire);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      active = false;
      window.removeEventListener("pointerdown", onInteraction);
      window.removeEventListener("keydown", onInteraction);
      document.removeEventListener("visibilitychange", acquire);
      document.removeEventListener("fullscreenchange", onFullscreen);
      if (lock) void lock.release().catch(() => {});
    };
  }, [enabled]);

  return {
    canFullscreen,
    fullscreen,
    showTip: enabled && showTip,
    enterFullscreen: () => {
      if (canFullscreen) void document.documentElement.requestFullscreen().catch(() => {});
    },
    dismissTip: () => {
      setShowTip(false);
      try { localStorage.setItem(tipKey, "1"); } catch { /* storage unavailable */ }
    },
  };
}