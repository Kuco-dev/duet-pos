import type { CartSnapshot, DisplayState } from "../../shared/types.ts";
import type { SettingsService } from "./settings.ts";
import { mediaUrl } from "./media.ts";

/**
 * Server-owned customer display state. Every change bumps `seq`, so clients can drop stale/out-of-order
 * messages and the QR always comes from the same snapshot as the displayed total.
 */
export class DisplayService {
  private seq = 0;
  private mode: DisplayState["mode"] = "idle";
  private thanks: DisplayState["thanks"] = null;
  private thanksTimer: NodeJS.Timeout | null = null;
  private thanksCounter = 0;
  private lastCart: CartSnapshot | null = null;
  private settings: SettingsService;
  private publish: (state: DisplayState) => void;

  constructor(settings: SettingsService, publish: (state: DisplayState) => void) {
    this.settings = settings;
    this.publish = publish;
  }

  state(cause = "snapshot"): DisplayState {
    const booth = this.settings.get("booth");
    const d = this.settings.get("display");
    const cart = this.lastCart;
    const showCart = this.mode === "cart" && cart !== null && cart.lines.length > 0;
    let transfer: NonNullable<DisplayState["cart"]>["transfer"] = null;
    if (showCart && cart.paymentMethod === "transfer" && cart.transfer) {
      transfer = {
        bankLabel: cart.transfer.bankLabel,
        accountNo: cart.transfer.accountNo,
        holder: cart.transfer.holder,
        showAccountInfo: d.showAccountInfo && !!cart.transfer.accountNo,
        deepLink: d.showTossQr && cart.total > 0 ? cart.transfer.deepLink : null,
        kakaoPayQrUrl: d.showKakaoPayQr ? cart.transfer.kakaoPayQrUrl : null,
      };
    }
    return {
      seq: this.seq,
      cause,
      mode: showCart ? "cart" : this.mode === "thanks" ? "thanks" : "idle",
      branding: {
        boothName: booth.boothName,
        eventName: booth.eventName,
        logoUrl: mediaUrl(booth.logoPath),
        welcomeText: d.welcomeText,
        thanksText: d.thanksText,
        theme: d.theme,
        bgColor: d.bgColor,
        accentColor: d.accentColor,
        showImages: d.showImages,
        thanksAnimation: d.thanksAnimation,
      },
      cart: showCart
        ? {
            cartId: cart.id,
            version: cart.version,
            lines: cart.lines.map((l) => ({
              key: String(l.id),
              name: l.name,
              variantName: l.variantName,
              imageUrl: d.showImages ? l.imageUrl : null,
              unitPrice: l.unitPrice,
              quantity: l.quantity,
              gross: l.gross,
              discount: l.itemDiscount + l.orderDiscountShare,
              net: l.net,
            })),
            subtotal: cart.subtotal,
            discountTotal: cart.discountTotal,
            total: cart.total,
            quantityTotal: cart.quantityTotal,
            paymentMethod: cart.paymentMethod,
            cash: cart.paymentMethod === "cash" ? { received: cart.cashReceived, change: cart.change } : null,
            transfer,
          }
        : null,
      thanks: this.mode === "thanks" ? this.thanks : null,
    };
  }

  private emit(cause: string): void {
    this.seq += 1;
    this.publish(this.state(cause));
  }

  private clearThanksTimer(): void {
    if (this.thanksTimer) clearTimeout(this.thanksTimer);
    this.thanksTimer = null;
  }

  cartChanged(cart: CartSnapshot, cause: string): void {
    this.lastCart = cart;
    if (cart.lines.length > 0) {
      const mode = this.settings.get("display").transitionMode;
      // In "timer" mode the thank-you screen stays until its timer ends, even if a new order starts.
      if (this.mode === "thanks" && mode === "timer") {
        this.emit(cause);
        return;
      }
      this.clearThanksTimer();
      this.mode = "cart";
    } else if (this.mode === "cart") {
      this.mode = "idle";
    }
    this.emit(cause);
  }

  orderRecorded(order: { orderNo: string; total: number; at: string }, freshCart: CartSnapshot): void {
    this.clearThanksTimer();
    this.lastCart = freshCart;
    const d = this.settings.get("display");
    this.thanksCounter += 1;
    const thanksId = this.thanksCounter;
    this.thanks = { thanksId, orderNo: order.orderNo, total: order.total, at: order.at };
    this.mode = "thanks";
    this.emit("order.recorded");
    if (d.transitionMode !== "next_order") {
      this.thanksTimer = setTimeout(() => {
        // Guard: only the timer of the latest thank-you screen may end it.
        if (this.mode !== "thanks" || this.thanks?.thanksId !== thanksId) return;
        this.thanksTimer = null;
        this.mode = this.lastCart && this.lastCart.lines.length > 0 ? "cart" : "idle";
        this.emit("display.reset");
      }, d.autoResetSeconds * 1000);
      this.thanksTimer.unref?.();
    }
  }

  reset(): void {
    this.clearThanksTimer();
    this.mode = this.lastCart && this.lastCart.lines.length > 0 ? "cart" : "idle";
    this.emit("display.reset");
  }

  settingsChanged(): void {
    this.emit("display.updated");
  }

  dispose(): void {
    this.clearThanksTimer();
  }
}
