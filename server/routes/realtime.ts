import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppContext } from "../app.ts";

function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export async function registerRealtimeRoutes(app: FastifyInstance, ctx: AppContext) {
  const { hub, cart, display, control } = ctx;

  // Seller socket: authenticated by the session cookie. Same-origin is enforced because cookies are SameSite=Strict
  // and the Origin header is checked below (WebSocket upgrades are GET requests, so the global hook skips them).
  app.get("/ws/seller", { websocket: true }, (socket, req) => {
    const s = req.seller;
    if (!s || s.lockedAt || !sameOrigin(req)) {
      socket.close(4001, "unauthorized");
      return;
    }
    const client = hub.add(socket, "seller", s.id, s.deviceLabel, req.clientInfo.ip);
    hub.send(client, { type: "hello", role: "seller", serverTime: new Date().toISOString() });
    hub.send(client, { type: "cart.updated", cart: cart.snapshot(), cause: "snapshot" });
    hub.send(client, { type: "control.changed", control: control.publicStatus() });
    hub.send(client, { type: "connection.status", displays: hub.displayClients(), sellers: hub.sellerCount() });
  });

  // Customer display socket: read-only; incoming messages are ignored except as liveness signals.
  app.get("/ws/display", { websocket: true }, (socket, req) => {
    const d = req.display;
    if (!d || !sameOrigin(req)) {
      socket.close(4001, "unauthorized");
      return;
    }
    const client = hub.add(socket, "display", d.id, d.deviceLabel, req.clientInfo.ip);
    hub.send(client, { type: "hello", role: "display", serverTime: new Date().toISOString() });
    hub.send(client, { type: "display.state", state: display.state("snapshot") });
  });
}
