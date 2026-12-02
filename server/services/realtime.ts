import type { WebSocket } from "ws";
import type { DisplayClientInfo, ServerMessage } from "../../shared/types.ts";
import type { AuthService } from "./auth.ts";

interface Client {
  ws: WebSocket;
  role: "seller" | "display";
  sessionId: string;
  deviceLabel: string;
  ip: string | null;
  alive: boolean;
}

const HEARTBEAT_MS = 5_000;

export class RealtimeHub {
  private clients = new Set<Client>();
  private timer: NodeJS.Timeout;
  private auth: AuthService;
  private lastSeen = new Map<string, number>();
  private disposed = false;
  onDisplayChange: () => void = () => {};

  constructor(auth: AuthService) {
    this.auth = auth;
    this.timer = setInterval(() => this.heartbeat(), HEARTBEAT_MS);
    this.timer.unref();
  }

  add(ws: WebSocket, role: Client["role"], sessionId: string, deviceLabel: string, ip: string | null): Client {
    const client: Client = { ws, role, sessionId, deviceLabel, ip, alive: true };
    this.clients.add(client);
    ws.on("pong", () => {
      client.alive = true;
    });
    ws.on("message", () => {
      client.alive = true;
    });
    ws.on("close", () => {
      this.clients.delete(client);
      this.lastSeen.set(sessionId, Date.now());
      if (role === "display" && !this.disposed) this.onDisplayChange();
    });
    ws.on("error", () => ws.terminate());
    if (role === "display") {
      this.auth.touchDisplay(sessionId);
      this.onDisplayChange();
    }
    return client;
  }

  send(client: Client, msg: ServerMessage): void {
    if (client.ws.readyState === client.ws.OPEN) client.ws.send(JSON.stringify(msg));
  }

  private broadcast(role: Client["role"], msg: ServerMessage): void {
    const data = JSON.stringify(msg);
    for (const c of this.clients) {
      if (c.role === role && c.ws.readyState === c.ws.OPEN) c.ws.send(data);
    }
  }

  toSellers(msg: ServerMessage): void {
    this.broadcast("seller", msg);
  }

  toDisplays(msg: ServerMessage): void {
    this.broadcast("display", msg);
  }

  hasSellerSocket(sessionId: string): boolean {
    for (const c of this.clients) if (c.role === "seller" && c.sessionId === sessionId) return true;
    return false;
  }

  lastSeenAt(sessionId: string): number | null {
    return this.lastSeen.get(sessionId) ?? null;
  }

  sellerCount(): number {
    const ids = new Set<string>();
    for (const c of this.clients) if (c.role === "seller") ids.add(c.sessionId);
    return ids.size;
  }

  /** Closes sockets of a revoked session so it cannot keep receiving state. */
  closeSession(sessionId: string): void {
    for (const c of this.clients) {
      if (c.sessionId === sessionId) {
        this.send(c, { type: "session.revoked" });
        c.ws.close(4001, "revoked");
      }
    }
  }

  displayClients(): DisplayClientInfo[] {
    const connected = new Set<string>();
    for (const c of this.clients) if (c.role === "display") connected.add(c.sessionId);
    return this.auth.listDisplaySessions().map((s) => ({
      sessionId: s.id,
      deviceLabel: s.device_label,
      ip: s.ip,
      connected: connected.has(s.id),
      createdAt: s.created_at,
      lastSeenAt: s.last_seen_at,
    }));
  }

  private heartbeat(): void {
    const t = Date.now();
    for (const c of this.clients) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      try {
        c.ws.ping();
        this.send(c, { type: "ping", t });
      } catch {
        c.ws.terminate();
      }
      if (c.role === "display") this.auth.touchDisplay(c.sessionId);
    }
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
    for (const c of this.clients) c.ws.terminate();
    this.clients.clear();
  }
}
