import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check, Copy, ImageOff } from "lucide-react";
import type { DisplayLine, DisplayState } from "@shared/types.ts";
import { copyText, num, won } from "../lib/format.ts";
import { qrDataUrl } from "../lib/qr.ts";

type Branding = DisplayState["branding"];
type Cart = NonNullable<DisplayState["cart"]>;
type Transfer = NonNullable<Cart["transfer"]>;

function contrastText(hex: string): string {
  const [red, green, blue] = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.179 ? "#000000" : "#ffffff";
}

export function displayTheme(branding: Branding): CSSProperties {
  return {
    colorScheme: branding.theme,
    "--display-bg": branding.bgColor,
    "--display-ink": contrastText(branding.bgColor),
    "--display-accent": branding.accentColor,
    "--display-on-accent": contrastText(branding.accentColor),
    "--display-surface-mix": branding.theme === "dark" ? "7%" : "4%",
  } as CSSProperties;
}

function Logo({ branding }: { branding: Branding }) {
  const [failed, setFailed] = useState(false);
  return branding.logoUrl && !failed ? (
    <img className="display-logo" src={branding.logoUrl} alt="" onError={() => setFailed(true)} />
  ) : (
    <span className="display-monogram" aria-hidden="true">{Array.from(branding.boothName.trim())[0] || "P"}</span>
  );
}

export function Brand({ branding, compact = false }: { branding: Branding; compact?: boolean }) {
  return (
    <div className={compact ? "display-brand display-brand-compact" : "display-brand"}>
      <Logo key={branding.logoUrl} branding={branding} />
      <div className="display-brand-name">
        {branding.eventName && <p>{branding.eventName}</p>}
        {compact ? <p className="display-booth">{branding.boothName}</p> : <h1 className="display-booth">{branding.boothName}</h1>}
      </div>
    </div>
  );
}

export function ThanksView({ thanks, branding }: { thanks: NonNullable<DisplayState["thanks"]>; branding: Branding }) {
  return (
    <section className={`display-center display-thanks${branding.thanksAnimation ? " display-thanks-motion" : ""}`}>
      <Brand branding={branding} />
      <span className="display-check" aria-hidden="true"><Check /></span>
      <p className="display-welcome">{branding.thanksText}</p>
      <div className="display-final"><span>최종 구매 금액</span><strong>{won(thanks.total)}</strong></div>
    </section>
  );
}

function LineImage({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  return <span className="display-line-image">{failed ? <ImageOff aria-hidden="true" /> :
    <img src={url} alt="" onError={() => setFailed(true)} />}</span>;
}

function CartLine({ line, showImage }: { line: DisplayLine; showImage: boolean }) {
  return (
    <li className="display-line">
      {showImage && line.imageUrl && <LineImage key={line.imageUrl} url={line.imageUrl} />}
      <div className="display-line-main">
        <strong>{line.name}</strong>
        {line.variantName && <p>{line.variantName}</p>}
        <p>{won(line.unitPrice)} × {num(line.quantity)}</p>
      </div>
      <div className="display-line-price">
        <strong>{won(line.net)}</strong>
        {line.discount > 0 && <p>할인 −{won(line.discount)}</p>}
      </div>
    </li>
  );
}

const qrCache = new Map<string, Promise<string>>();

function getQr(deepLink: string): Promise<string> {
  const cached = qrCache.get(deepLink);
  if (cached) return cached;
  if (qrCache.size >= 8) {
    const oldest = qrCache.keys().next();
    if (!oldest.done) qrCache.delete(oldest.value);
  }
  const pending = qrDataUrl(deepLink, 1024).catch((error: unknown) => {
    if (qrCache.get(deepLink) === pending) qrCache.delete(deepLink);
    throw error;
  });
  qrCache.set(deepLink, pending);
  return pending;
}

function TossQr({ deepLink }: { deepLink: string }) {
  const [image, setImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void getQr(deepLink).then(
      (url) => { if (active) setImage(url); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [deepLink]);

  const includesAmount = new URL(deepLink).searchParams.has("amount");
  return (
    <QrCard title="토스" caption={includesAmount ? "토스 앱 또는 카메라로 스캔하면 금액이 자동 입력됩니다." :
      "토스 앱 또는 카메라로 스캔한 뒤 위 금액을 직접 입력해 주세요."}>
      {image ? <img src={image} alt="토스 송금 QR 코드" /> :
        <span role="status">{failed ? "QR을 표시할 수 없습니다." : "QR을 준비하고 있습니다."}</span>}
    </QrCard>
  );
}

function QrCard({ title, caption, children }: { title: string; caption: string; children: ReactNode }) {
  return (
    <figure className="display-qr">
      <h2>{title}</h2>
      <div className="display-qr-square">{children}</div>
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

function KakaoPayQr({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <QrCard title="카카오페이" caption="카카오페이로 스캔한 뒤 위 금액을 직접 입력해 주세요.">
      {failed ? <span role="status">QR을 표시할 수 없습니다.</span> :
        <img className="display-kakao-qr" src={url} alt="카카오페이 송금 QR 코드" onError={() => setFailed(true)} />}
    </QrCard>
  );
}

function Account({ transfer }: { transfer: Transfer }) {
  const account = useRef<HTMLSpanElement>(null);
  const [feedback, setFeedback] = useState("");

  async function copyAccount() {
    if (await copyText(transfer.accountNo)) {
      setFeedback("계좌번호를 복사했습니다.");
      return;
    }
    if (!account.current) return;
    const range = document.createRange();
    range.selectNodeContents(account.current);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    setFeedback("선택된 계좌번호를 직접 복사해 주세요.");
  }

  return (
    <div className="display-account">
      <dl className="display-details">
        {transfer.bankLabel && <div><dt>은행</dt><dd>{transfer.bankLabel}</dd></div>}
        <div><dt>계좌번호</dt><dd>
          <span className="display-account-number" ref={account}>{transfer.accountNo}</span>
          <button type="button" className="display-action" onClick={() => void copyAccount()}>
            <Copy aria-hidden="true" /> 계좌번호 복사
          </button>
        </dd></div>
        {transfer.holder.trim() && <div><dt>예금주</dt><dd>{transfer.holder}</dd></div>}
      </dl>
      {feedback && <p className="display-copy-feedback" role="status">{feedback}</p>}
    </div>
  );
}

function TransferView({ cart, branding }: { cart: Cart; branding: Branding }) {
  const { transfer } = cart;
  const hasBoth = transfer?.deepLink && transfer.kakaoPayQrUrl;
  return (
    <section className="display-transfer display-enter" aria-label="계좌이체 안내">
      <header className="display-cart-header"><Brand branding={branding} compact /></header>
      <div className="display-transfer-total">
        <h1>계좌이체 결제 금액</h1>
        <strong>{won(cart.total)}</strong>
        <p>총 {num(cart.quantityTotal)}개{cart.discountTotal > 0 &&
          <> · 상품 금액 {won(cart.subtotal)} · 할인 −{won(cart.discountTotal)}</>}</p>
      </div>
      {transfer?.showAccountInfo && <Account key={transfer.accountNo} transfer={transfer} />}
      {(transfer?.deepLink || transfer?.kakaoPayQrUrl) && (
        <div className={`display-transfer-qrs${hasBoth ? " display-transfer-qrs-dual" : ""}`}>
          {transfer.deepLink && <TossQr key={transfer.deepLink} deepLink={transfer.deepLink} />}
          {transfer.kakaoPayQrUrl && <KakaoPayQr key={transfer.kakaoPayQrUrl} url={transfer.kakaoPayQrUrl} />}
        </div>
      )}
      {!transfer?.showAccountInfo && !transfer?.deepLink && !transfer?.kakaoPayQrUrl && (
        <p className="display-transfer-empty">판매자에게 송금 계좌를 문의해 주세요.</p>
      )}
    </section>
  );
}

export function CartView({ cart, branding }: { cart: Cart; branding: Branding }) {
  if (cart.paymentMethod === "transfer") return <TransferView cart={cart} branding={branding} />;
  const cash = cart.paymentMethod === "cash" ? cart.cash : null;
  const hasCash = cash && (cash.received !== null || cash.change !== null);
  return (
    <section className="display-cart display-enter" aria-label="구매 내역">
      <header className="display-cart-header"><Brand branding={branding} compact /></header>
      <div className="display-cart-grid">
        <section className="display-items" aria-labelledby="display-cart-title">
          <header><h1 id="display-cart-title">구매 내역</h1><span>총 {num(cart.quantityTotal)}개</span></header>
          <ul className="display-lines" tabIndex={0} aria-label="상품 목록">
            {cart.lines.map((line) => <CartLine key={line.key} line={line} showImage={branding.showImages} />)}
          </ul>
        </section>
        <section className="display-payment" aria-label="결제 금액 및 안내">
          <div className="display-totals">
            <dl className="display-details">
              <div><dt>상품 금액</dt><dd>{won(cart.subtotal)}</dd></div>
              {cart.discountTotal > 0 && <div><dt>할인</dt><dd>−{won(cart.discountTotal)}</dd></div>}
            </dl>
            <div className="display-total"><span>결제 금액</span><strong>{won(cart.total)}</strong></div>
          </div>
          {hasCash && <div className="display-payment-info">
            <dl className="display-details display-cash">
              {cash.received !== null && <div><dt>받은 금액</dt><dd>{won(cash.received)}</dd></div>}
              {cash.change !== null && <div><dt>거스름돈</dt><dd>{won(cash.change)}</dd></div>}
            </dl>
          </div>}
        </section>
      </div>
    </section>
  );
}