import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppContext } from "../app.ts";
import type { AuthStatus } from "../../shared/types.ts";
import { type AttemptClient, DISPLAY_COOKIE, SELLER_COOKIE } from "../services/auth.ts";
import { writeAudit } from "../services/audit.ts";
import { deviceLabelFromUserAgent } from "../util.ts";

// Secure is set only behind an HTTPS relay; the LAN and localhost addresses are plain HTTP.
const cookieOptions = (req: FastifyRequest) => ({ path: "/", httpOnly: true, sameSite: "strict" as const, secure: req.clientInfo.https });

/**
 * A device that already holds a seller session (unlock, PIN change) is limited per session:
 * strangers' failures cannot block it, and changing IP addresses does not reset its own backoff.
 */
export function attemptClient(req: FastifyRequest): AttemptClient {
  const { key, scope, ip } = req.clientInfo;
  if (req.seller) return { key: `session:${req.seller.id}`, ip, pool: null };
  return { key, ip, pool: scope === "local" ? null : scope };
}

export async function registerAuthRoutes(app: FastifyInstance, ctx: AppContext) {
  const { auth } = ctx;

  const status = (req: FastifyRequest): AuthStatus => {
    const s = req.seller;
    return {
      pinConfigured: auth.isPinConfigured(),
      canSetup: req.clientInfo.scope === "local",
      authenticated: !!s,
      locked: !!s?.lockedAt,
      csrfToken: s?.csrfToken ?? null,
      sessionId: s?.id ?? null,
      deviceLabel: s?.deviceLabel ?? null,
      // Shown only to a logged-in device: a stranger has no use for how long an unattended screen stays open.
      autoLockMinutes: s ? ctx.settings.get("security").autoLockMinutes : 0,
      retryAfter: auth.limiter.retryAfter(attemptClient(req)),
    };
  };

  const issueSession = (req: FastifyRequest, reply: FastifyReply, deviceId: unknown) => {
    const { token, session } = auth.createSellerSession(
      deviceLabelFromUserAgent(req.headers["user-agent"]),
      req.clientInfo.ip,
      typeof deviceId === "string" ? deviceId : null,
    );
    reply.setCookie(SELLER_COOKIE, token, { ...cookieOptions(req), maxAge: 30 * 86_400 });
    req.seller = session;
  };

  app.get("/api/auth/status", async (req) => status(req));

  // First-run PIN setup is restricted to the laptop itself so a stranger on the LAN cannot claim the POS.
  app.post<{ Body: { pin: string; deviceId?: string } }>("/api/auth/setup", async (req, reply) => {
    await ctx.requireLocal(req, reply);
    await auth.setupPin(req.body?.pin);
    issueSession(req, reply, req.body?.deviceId);
    return status(req);
  });

  app.post<{ Body: { pin: string; deviceId?: string } }>("/api/auth/login", async (req, reply) => {
    await auth.checkPin(req.body?.pin, attemptClient(req));
    if (req.seller) {
      auth.revokeSeller(req.seller.id);
      ctx.hub.closeSession(req.seller.id);
    }
    issueSession(req, reply, req.body?.deviceId);
    writeAudit(ctx.db, { action: "auth.login", entity: "auth", after: { ip: req.clientInfo.ip, via: req.clientInfo.scope }, deviceId: req.seller?.deviceId ?? null });
    return status(req);
  });

  app.post("/api/auth/logout", async (req, reply) => {
    if (req.seller) {
      if (req.headers["x-csrf-token"] !== req.seller.csrfToken) return status(req);
      auth.revokeSeller(req.seller.id);
      ctx.control.release(req.seller.id);
      ctx.hub.closeSession(req.seller.id);
    }
    reply.clearCookie(SELLER_COOKIE, cookieOptions(req));
    req.seller = null;
    return status(req);
  });

  app.post("/api/auth/lock", async (req) => {
    const s = req.seller;
    if (s && req.headers["x-csrf-token"] === s.csrfToken) {
      auth.lock(s.id);
      // A locked screen must stop receiving carts and orders, not just stop sending requests.
      ctx.hub.closeUnauthorized();
      req.seller = { ...s, lockedAt: new Date().toISOString() };
    }
    return status(req);
  });

  app.post<{ Body: { pin: string } }>("/api/auth/unlock", async (req) => {
    const s = req.seller;
    if (!s) return status(req);
    await auth.checkPin(req.body?.pin, attemptClient(req));
    auth.unlock(s.id);
    req.seller = { ...s, lockedAt: null };
    return status(req);
  });

  app.post<{ Body: { currentPin: string; newPin: string } }>(
    "/api/auth/change-pin",
    { preHandler: ctx.requireSeller },
    async (req) => {
      await auth.changePin(req.body?.currentPin, req.body?.newPin, attemptClient(req), req.seller!.id);
      // Every other device was just signed out; their open sockets go with them.
      ctx.hub.closeUnauthorized();
      return status(req);
    },
  );

  // ─────────── Customer display pairing (read-only token) ───────────

  app.get("/api/display/session", async (req) => ({ paired: !!req.display, deviceLabel: req.display?.deviceLabel ?? null }));

  // `code` is either the 6-digit code typed by hand or the long single-use token carried by the pairing QR.
  app.post<{ Body: { code: string } }>("/api/display/pair", async (req, reply) => {
    const { key, scope, ip } = req.clientInfo;
    const { token, session } = auth.pairDisplay(req.body?.code, deviceLabelFromUserAgent(req.headers["user-agent"]), ip, {
      key,
      ip,
      pool: scope === "local" ? null : scope,
    });
    reply.setCookie(DISPLAY_COOKIE, token, { ...cookieOptions(req), maxAge: 365 * 86_400 });
    return { paired: true, deviceLabel: session.deviceLabel };
  });
}
