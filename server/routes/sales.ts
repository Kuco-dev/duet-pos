import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppContext } from "../app.ts";
import type {
  AddCustomInput,
  AddItemInput,
  CancelInput,
  CheckoutInput,
  CheckoutResult,
  MemoInput,
  OrderQuery,
  PaymentMethodChangeInput,
  PaymentRecordInput,
  RefundInput,
  ReviseOrderInput,
  UpdateCartInput,
  UpdateLineInput,
} from "../../shared/types.ts";
import { idParam } from "./catalog.ts";

export async function registerSalesRoutes(app: FastifyInstance, ctx: AppContext) {
  const { cart, orders, display, control } = ctx;
  const seller = { preHandler: ctx.requireSeller };
  const writer = { preHandler: [ctx.requireSeller, ctx.requireController] };
  const dev = (req: FastifyRequest) => req.seller?.deviceId ?? null;

  // ─────────── Active cart ───────────

  app.get("/api/cart", seller, async () => cart.snapshot());

  const mutateCart = <T>(cause: string, fn: (body: T) => ReturnType<typeof cart.snapshot>) =>
    async (req: FastifyRequest) => {
      const snapshot = fn(req.body as T);
      ctx.emitCart(snapshot, cause);
      return snapshot;
    };

  app.post("/api/cart/items", writer, mutateCart<AddItemInput>("cart.updated", (b) => cart.addItem(b)));
  app.post("/api/cart/custom", writer, mutateCart<AddCustomInput>("cart.updated", (b) => cart.addCustom(b)));
  app.patch<{ Params: { id: string } }>("/api/cart/items/:id", writer, async (req) => {
    const snapshot = cart.updateLine(idParam(req), req.body as UpdateLineInput);
    ctx.emitCart(snapshot, "cart.updated");
    return snapshot;
  });
  app.delete<{ Params: { id: string } }>("/api/cart/items/:id", writer, async (req) => {
    const snapshot = cart.removeLine(idParam(req));
    ctx.emitCart(snapshot, "cart.updated");
    return snapshot;
  });
  app.patch("/api/cart", writer, async (req) => {
    const body = (req.body ?? {}) as UpdateCartInput;
    const snapshot = cart.update(body);
    const cause =
      body.paymentMethod !== undefined ? "payment-method.changed" : body.cashReceived !== undefined ? "cash-details.updated" : "cart.updated";
    ctx.emitCart(snapshot, cause);
    return snapshot;
  });
  app.post("/api/cart/clear", writer, async () => {
    const snapshot = cart.clear();
    ctx.emitCart(snapshot, "cart.cleared");
    return snapshot;
  });

  app.get("/api/cart/held", seller, async () => cart.held());
  app.post<{ Body: { label?: string } }>("/api/cart/hold", writer, async (req) => {
    const snapshot = cart.hold(req.body?.label ?? "");
    ctx.emitCart(snapshot, "cart.cleared");
    return snapshot;
  });
  app.post<{ Params: { id: string } }>("/api/cart/held/:id/resume", writer, async (req) => {
    const snapshot = cart.resume(idParam(req));
    ctx.emitCart(snapshot, "cart.updated");
    return snapshot;
  });
  app.delete<{ Params: { id: string } }>("/api/cart/held/:id", writer, async (req) => {
    cart.discardHeld(idParam(req));
    return cart.held();
  });

  app.post("/api/cart/checkout", writer, async (req): Promise<CheckoutResult> => {
    const input = req.body as CheckoutInput;
    const { replayed, orderId } = orders.checkout(input, dev(req));
    const order = orders.detail(orderId);
    const snapshot = cart.snapshot();
    if (!replayed) {
      ctx.hub.toSellers({ type: "order.recorded", orderId, orderNo: order.orderNo, total: order.total });
      ctx.hub.toSellers({ type: "cart.updated", cart: snapshot, cause: "order.recorded" });
      display.orderRecorded({ orderNo: order.orderNo, total: order.total, at: order.createdAt }, snapshot);
    }
    return { replayed, order, cart: snapshot };
  });

  app.post("/api/display/reset", writer, async () => {
    display.reset();
    return { ok: true };
  });

  // ─────────── Seller control (single active sales session) ───────────

  app.get("/api/control", seller, async (req) => control.status(req.seller!.id));
  app.post("/api/control/claim", seller, async (req) => {
    control.claim(req.seller!.id);
    return control.status(req.seller!.id);
  });
  app.post("/api/control/release", seller, async (req) => {
    control.release(req.seller!.id);
    return control.status(req.seller!.id);
  });

  // ─────────── Orders (sales history) ───────────

  app.get<{ Querystring: OrderQuery }>("/api/orders", seller, async (req) => orders.list(req.query));
  app.get<{ Params: { id: string } }>("/api/orders/:id", seller, async (req) => orders.detail(idParam(req)));

  const orderChanged = (id: number) => ctx.hub.toSellers({ type: "order.updated", orderId: id });

  app.post<{ Params: { id: string } }>("/api/orders/:id/revise", seller, async (req) => {
    const id = idParam(req);
    const detail = orders.revise(id, req.body as ReviseOrderInput, dev(req));
    orderChanged(id);
    return detail;
  });
  app.post<{ Params: { id: string } }>("/api/orders/:id/payment-method", seller, async (req) => {
    const id = idParam(req);
    const detail = orders.changePaymentMethod(id, req.body as PaymentMethodChangeInput, dev(req));
    orderChanged(id);
    return detail;
  });
  app.post<{ Params: { id: string } }>("/api/orders/:id/memo", seller, async (req) => {
    const id = idParam(req);
    const detail = orders.updateMemo(id, req.body as MemoInput, dev(req));
    orderChanged(id);
    return detail;
  });
  app.post<{ Params: { id: string } }>("/api/orders/:id/refund", seller, async (req) => {
    const id = idParam(req);
    const detail = orders.refund(id, req.body as RefundInput, dev(req));
    orderChanged(id);
    return detail;
  });
  app.post<{ Params: { id: string } }>("/api/orders/:id/cancel", seller, async (req) => {
    const id = idParam(req);
    const detail = orders.cancel(id, req.body as CancelInput, dev(req));
    orderChanged(id);
    return detail;
  });
  app.post<{ Params: { id: string } }>("/api/orders/:id/payments", seller, async (req) => {
    const id = idParam(req);
    const detail = orders.recordPayment(id, req.body as PaymentRecordInput, dev(req));
    orderChanged(id);
    return detail;
  });
  app.post<{ Params: { id: string } }>("/api/orders/:id/clone", writer, async (req) => {
    const snapshot = orders.cloneToCart(idParam(req));
    ctx.emitCart(snapshot, "cart.updated");
    return snapshot;
  });
}
