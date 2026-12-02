import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  AllSettings,
  AuthStatus,
  CartSnapshot,
  Catalog,
  ControlStatus,
  DisplayClientInfo,
  ServerMessage,
  SettingsGroup,
} from "@shared/types.ts";
import { ApiError, api, deviceId, setAuthLostHandler, setCsrfToken } from "../lib/api.ts";
import { LiveSocket, type SocketStatus } from "../lib/socket.ts";

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  text: string;
}

interface SellerState {
  auth: AuthStatus | null;
  refreshAuth: () => Promise<AuthStatus>;
  applyAuth: (s: AuthStatus) => void;
  catalog: Catalog | null;
  reloadCatalog: () => Promise<void>;
  settings: AllSettings | null;
  reloadSettings: () => Promise<void>;
  saveSettings: <K extends SettingsGroup>(group: K, patch: Partial<AllSettings[K]> | AllSettings[K]) => Promise<AllSettings>;
  cart: CartSnapshot | null;
  /** True while a cart mutation is in flight; the UI shows server-confirmed state only. */
  cartBusy: boolean;
  mutateCart: (fn: () => Promise<CartSnapshot>) => Promise<CartSnapshot | null>;
  socket: SocketStatus;
  displays: DisplayClientInfo[];
  control: ControlStatus | null;
  claimControl: () => Promise<void>;
  orderTick: number;
  toasts: Toast[];
  toast: (text: string, kind?: Toast["kind"]) => void;
  dismissToast: (id: number) => void;
  reportError: (e: unknown) => void;
}

const Ctx = createContext<SellerState | null>(null);

export function useSeller(): SellerState {
  const v = useContext(Ctx);
  if (!v) throw new Error("SellerProvider missing");
  return v;
}

export function SellerProvider({ children }: { children: ReactNode }) {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [settings, setSettings] = useState<AllSettings | null>(null);
  const [cart, setCart] = useState<CartSnapshot | null>(null);
  const [cartBusy, setCartBusy] = useState(false);
  const [socket, setSocket] = useState<SocketStatus>("connecting");
  const [displays, setDisplays] = useState<DisplayClientInfo[]>([]);
  const [control, setControl] = useState<ControlStatus | null>(null);
  const [orderTick, setOrderTick] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const cartVersion = useRef<{ id: number; version: number }>({ id: 0, version: 0 });
  const busyCount = useRef(0);

  const toast = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-3), { id, kind, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6_000 : 3_000);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const applyAuth = useCallback((s: AuthStatus) => {
    setCsrfToken(s.csrfToken);
    setAuth(s);
  }, []);

  const refreshAuth = useCallback(async () => {
    const s = await api.get<AuthStatus>("/api/auth/status");
    applyAuth(s);
    return s;
  }, [applyAuth]);

  useEffect(() => {
    setAuthLostHandler(() => void refreshAuth());
    void refreshAuth().catch(() => setAuth({ pinConfigured: true, canSetup: false, authenticated: false, locked: false, csrfToken: null, sessionId: null, deviceLabel: null, autoLockMinutes: 0, retryAfter: 0 }));
  }, [refreshAuth]);

  const acceptCart = useCallback((c: CartSnapshot) => {
    // Ignore older snapshots that arrive after a newer one (socket vs HTTP response race).
    if (c.id === cartVersion.current.id && c.version < cartVersion.current.version) return;
    cartVersion.current = { id: c.id, version: c.version };
    setCart(c);
  }, []);

  const reportError = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError) {
        if (e.code === "UNAUTHENTICATED" || e.code === "LOCKED") return;
        toast(e.message, "error");
      } else toast((e as Error)?.message ?? "알 수 없는 오류가 발생했습니다.", "error");
    },
    [toast],
  );

  const reloadCatalog = useCallback(async () => setCatalog(await api.get<Catalog>("/api/catalog")), []);
  const reloadSettings = useCallback(async () => setSettings(await api.get<AllSettings>("/api/settings")), []);
  const saveSettings = useCallback(async <K extends SettingsGroup>(group: K, patch: Partial<AllSettings[K]> | AllSettings[K]) => {
    const next = await api.patch<AllSettings>(`/api/settings/${group}`, patch);
    setSettings(next);
    return next;
  }, []);

  const loadAll = useCallback(async () => {
    const [cat, set, c, ctl] = await Promise.all([
      api.get<Catalog>("/api/catalog"),
      api.get<AllSettings>("/api/settings"),
      api.get<CartSnapshot>("/api/cart"),
      api.get<ControlStatus>("/api/control"),
    ]);
    setCatalog(cat);
    setSettings(set);
    acceptCart(c);
    setControl(ctl);
  }, [acceptCart]);

  const ready = !!auth?.authenticated && !auth.locked;

  useEffect(() => {
    if (!ready) return;
    void loadAll().catch(reportError);
    const sock = new LiveSocket(
      "/ws/seller",
      (m: ServerMessage) => {
        switch (m.type) {
          case "cart.updated":
            acceptCart(m.cart);
            break;
          case "catalog.updated":
            void reloadCatalog();
            break;
          case "settings.updated":
            void reloadSettings();
            break;
          case "connection.status":
            setDisplays(m.displays);
            break;
          case "control.changed":
            setControl({ ...m.control, isController: m.control.controllerSessionId === auth?.sessionId });
            break;
          case "order.recorded":
          case "order.updated":
            setOrderTick((t) => t + 1);
            break;
          case "session.revoked":
            void refreshAuth();
            break;
        }
      },
      (s, info) => {
        setSocket(s);
        if (s === "open") void api.get<CartSnapshot>("/api/cart").then(acceptCart).catch(() => {});
        if (s === "closed" && info.closeCode === 4001) void refreshAuth();
      },
    );
    return () => sock.close();
  }, [ready, auth?.sessionId, loadAll, acceptCart, reloadCatalog, reloadSettings, refreshAuth, reportError]);

  const mutateCart = useCallback(
    async (fn: () => Promise<CartSnapshot>) => {
      busyCount.current += 1;
      setCartBusy(true);
      try {
        const c = await fn();
        acceptCart(c);
        return c;
      } catch (e) {
        if (e instanceof ApiError && e.code === "NOT_CONTROLLER") {
          setControl(await api.get<ControlStatus>("/api/control"));
        }
        reportError(e);
        return null;
      } finally {
        busyCount.current -= 1;
        if (busyCount.current === 0) setCartBusy(false);
      }
    },
    [acceptCart, reportError],
  );

  const claimControl = useCallback(async () => {
    setControl(await api.post<ControlStatus>("/api/control/claim"));
    acceptCart(await api.get<CartSnapshot>("/api/cart"));
  }, [acceptCart]);

  useEffect(() => {
    void deviceId();
  }, []);

  const value = useMemo<SellerState>(
    () => ({
      auth,
      refreshAuth,
      applyAuth,
      catalog,
      reloadCatalog,
      settings,
      reloadSettings,
      saveSettings,
      cart,
      cartBusy,
      mutateCart,
      socket,
      displays,
      control,
      claimControl,
      orderTick,
      toasts,
      toast,
      dismissToast,
      reportError,
    }),
    [auth, refreshAuth, applyAuth, catalog, reloadCatalog, settings, reloadSettings, saveSettings, cart, cartBusy, mutateCart, socket, displays, control, claimControl, orderTick, toasts, toast, dismissToast, reportError],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
