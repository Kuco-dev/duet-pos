import type { ServerMessage } from "@shared/types.ts";

export type SocketStatus = "connecting" | "open" | "closed";

/**
 * Auto-reconnecting WebSocket with liveness detection. The server pings every 5s;
 * if nothing arrives for 12s the socket is treated as dead so stale state is never shown as live.
 */
export class LiveSocket {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: number | null = null;
  private watchdog: number | null = null;
  private stopped = false;
  private path: string;
  private onMessage: (m: ServerMessage) => void;
  private onStatus: (s: SocketStatus, info: { closeCode?: number }) => void;
  lastMessageAt = 0;

  constructor(path: string, onMessage: (m: ServerMessage) => void, onStatus: (s: SocketStatus, info: { closeCode?: number }) => void) {
    this.path = path;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.connect();
    document.addEventListener("visibilitychange", this.onVisible);
    window.addEventListener("online", this.onVisible);
  }

  private onVisible = () => {
    if (document.visibilityState === "visible" && (!this.ws || this.ws.readyState > 1)) {
      this.retry = 0;
      this.reconnectNow();
    }
  };

  private url(): string {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}${this.path}`;
  }

  private connect(): void {
    if (this.stopped) return;
    this.onStatus("connecting", {});
    const ws = new WebSocket(this.url());
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.lastMessageAt = Date.now();
      this.onStatus("open", {});
      this.armWatchdog();
    };
    ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      this.armWatchdog();
      try {
        const msg = JSON.parse(ev.data as string) as ServerMessage;
        if (msg.type === "ping") return;
        this.onMessage(msg);
      } catch {
        // ignore malformed frames
      }
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.clearWatchdog();
      this.onStatus("closed", { closeCode: ev.code });
      if (ev.code === 4001) return; // unauthorized: caller decides what to do
      this.schedule();
    };
    ws.onerror = () => ws.close();
  }

  private armWatchdog(): void {
    this.clearWatchdog();
    this.watchdog = window.setTimeout(() => {
      this.ws?.close();
    }, 12_000);
  }

  private clearWatchdog(): void {
    if (this.watchdog) window.clearTimeout(this.watchdog);
    this.watchdog = null;
  }

  private schedule(): void {
    if (this.stopped) return;
    const delay = Math.min(500 * 2 ** this.retry, 5_000);
    this.retry += 1;
    this.timer = window.setTimeout(() => this.connect(), delay);
  }

  reconnectNow(): void {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = null;
    const old = this.ws;
    this.ws = null;
    old?.close();
    this.connect();
  }

  close(): void {
    this.stopped = true;
    if (this.timer) window.clearTimeout(this.timer);
    this.clearWatchdog();
    document.removeEventListener("visibilitychange", this.onVisible);
    window.removeEventListener("online", this.onVisible);
    this.ws?.close();
  }
}
