import type { ControlStatus } from "../../shared/types.ts";
import { HttpError } from "../util.ts";
import type { AuthService, SellerSession } from "./auth.ts";
import type { RealtimeHub } from "./realtime.ts";

const STALE_MS = 15_000;

/**
 * One active sales session at a time. Another device may write to the cart only after the
 * controller goes away (no socket and no requests for 15s) or after an explicit, confirmed takeover.
 */
export class ControlService {
  private controllerId: string | null = null;
  private lastActivity = new Map<string, number>();
  private hub: RealtimeHub;
  private auth: AuthService;
  onChange: () => void = () => {};

  constructor(hub: RealtimeHub, auth: AuthService) {
    this.hub = hub;
    this.auth = auth;
  }

  noteActivity(sessionId: string): void {
    this.lastActivity.set(sessionId, Date.now());
  }

  private isStale(id: string): boolean {
    if (!this.auth.sessionById(id)) return true;
    if (this.hub.hasSellerSocket(id)) return false;
    const last = Math.max(this.lastActivity.get(id) ?? 0, this.hub.lastSeenAt(id) ?? 0);
    return Date.now() - last > STALE_MS;
  }

  status(sessionId: string | null): ControlStatus {
    const id = this.controllerId;
    const label = id ? (this.auth.sessionById(id)?.deviceLabel ?? null) : null;
    return { controllerSessionId: id, controllerLabel: label, isController: id !== null && id === sessionId };
  }

  publicStatus(): Omit<ControlStatus, "isController"> {
    const { controllerSessionId, controllerLabel } = this.status(null);
    return { controllerSessionId, controllerLabel };
  }

  ensure(session: SellerSession): void {
    if (this.controllerId === session.id) return;
    if (this.controllerId === null || this.isStale(this.controllerId)) {
      this.claim(session.id);
      return;
    }
    const label = this.auth.sessionById(this.controllerId)?.deviceLabel ?? "다른 기기";
    throw new HttpError(409, "NOT_CONTROLLER", `현재 ${label}에서 판매를 진행 중입니다. 제어권을 가져온 뒤 다시 시도하세요.`, {
      controllerLabel: label,
    });
  }

  claim(sessionId: string): void {
    if (this.controllerId === sessionId) return;
    this.controllerId = sessionId;
    this.onChange();
  }

  release(sessionId: string): void {
    if (this.controllerId !== sessionId) return;
    this.controllerId = null;
    this.onChange();
  }
}
