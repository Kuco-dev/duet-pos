import fs from "node:fs";
import path from "node:path";
import { type Browser, type BrowserContext, type Locator, type Page, expect, test } from "@playwright/test";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import QRCode from "qrcode";

const PIN = "482915";
// Non-transferable dummy account used only for automated tests.
const ACCOUNT = "0000123456789";
const KAKAO_LINK = "https://qr.kakaopay.com/TESTONLY0000000000000000";
const SHOTS = path.resolve("screenshots/e2e");
fs.mkdirSync(SHOTS, { recursive: true });

const VIEWPORTS = {
  desktop: { width: 1920, height: 1080 },
  laptop: { width: 1366, height: 768 },
  phone: { width: 390, height: 844 },
  tabletLandscape: { width: 1280, height: 800 },
  tabletPortrait: { width: 800, height: 1280 },
} as const;

// Screenshots are committed, so anything that identifies the machine running the tests (its LAN address) is masked.
async function shot(page: Page, name: string, mask: Locator[] = []) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false, mask, maskColor: "#cbd5e1" });
}

async function noHorizontalScroll(page: Page) {
  const { sw, cw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(sw, "horizontal overflow").toBeLessThanOrEqual(cw);
}

async function api(page: Page, method: string, url: string, body?: unknown) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const s = await (await fetch("/api/auth/status")).json();
      const r = await fetch(url, {
        method,
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), "x-csrf-token": s.csrfToken ?? "" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    { method, url, body },
  );
}

function decodeQr(buf: Buffer): string | null {
  const png = PNG.sync.read(buf);
  return jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data ?? null;
}

async function qrOnScreen(page: Page, selector: string): Promise<string | null> {
  const loc = page.locator(selector);
  await expect(loc).toBeVisible();
  const box = (await loc.boundingBox())!;
  const buf = await page.screenshot({ clip: { x: box.x - 8, y: box.y - 8, width: box.width + 16, height: box.height + 16 } });
  return decodeQr(buf);
}

async function setTheme(page: Page, theme: "light" | "dark") {
  await api(page, "PATCH", "/api/settings/seller", { theme });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

let browser: Browser;
let sellerCtx: BrowserContext;
let seller: Page;
let displayCtx: BrowserContext;
let display: Page;

test.describe.serial("Duet POS end-to-end", () => {
  const external: string[] = [];

  /** Simulates a booth without internet: any request leaving localhost fails and is recorded. */
  async function offline(ctx: BrowserContext) {
    await ctx.route(/^(?!https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/)(https?|wss?):\/\//, (route) => {
      external.push(route.request().url());
      return route.abort("internetdisconnected");
    });
  }

  test.beforeAll(async ({ browser: b }) => {
    browser = b;
    sellerCtx = await browser.newContext({ viewport: VIEWPORTS.laptop });
    await offline(sellerCtx);
    seller = await sellerCtx.newPage();
  });

  test.afterAll(async () => {
    await sellerCtx?.close();
    await displayCtx?.close();
  });

  test("first run: PIN setup, then the sales screen", async () => {
    await seller.goto("/pos");
    await expect(seller.getByRole("heading", { name: "판매자 PIN 설정" })).toBeVisible();
    await seller.getByLabel("PIN", { exact: true }).fill("12345");
    await seller.getByLabel("PIN 확인").fill("12345");
    await seller.getByRole("button", { name: "PIN 설정" }).click();
    await expect(seller.getByRole("alert")).toHaveText("숫자 6~8자리 PIN을 입력하세요.");
    await seller.getByLabel("PIN", { exact: true }).fill(PIN);
    await seller.getByLabel("PIN 확인").fill(PIN);
    await seller.getByRole("button", { name: "PIN 설정" }).click();
    await expect(seller.getByRole("heading", { name: "판매를 시작하기 전에 준비해 주세요" })).toBeVisible();
    await expect(seller.locator("button.sales-product")).toHaveCount(0);
    await api(seller, "PATCH", "/api/settings/booth", { boothName: "Duet Studio", eventName: "봄 마켓" });
    await api(seller, "PATCH", "/api/settings/display", { autoResetSeconds: 3 });
  });

  test("setup guide stays until every requirement is met, then opens the sales screen", async () => {
    const step = (id: string) => seller.locator(`[data-step="${id}"]`);
    await expect(seller.getByRole("status").filter({ hasText: "5개 중 1개 완료" })).toBeVisible();
    await expect(step("pin")).toHaveAttribute("data-done", "true");
    for (const id of ["account", "kakaopay", "autolock", "display"]) await expect(step(id)).toHaveAttribute("data-done", "false");
    await noHorizontalScroll(seller);
    await shot(seller, "setup-guide-laptop");
    await seller.setViewportSize(VIEWPORTS.phone);
    await noHorizontalScroll(seller);
    await shot(seller, "setup-guide-phone");
    await seller.setViewportSize(VIEWPORTS.laptop);

    // Dummy payloads (not real accounts / KakaoPay codes).
    const tossPng = await QRCode.toBuffer(`supertoss://send?amount=0&bank=${encodeURIComponent("카카오")}&accountNo=${ACCOUNT}&origin=qr`, { margin: 4, scale: 8 });
    const kakaoPng = await QRCode.toBuffer(KAKAO_LINK, { margin: 4, scale: 8 });
    await step("account").getByRole("button", { name: "설정 열기" }).click();
    const input = step("account").getByLabel("송금 QR 이미지 선택");
    await input.setInputFiles({ name: "toss.png", mimeType: "image/png", buffer: tossPng });
    await expect(seller.getByText("토스 QR에서 은행과 계좌번호를 불러왔습니다.", { exact: false })).toBeVisible({ timeout: 20_000 });
    await expect(step("account").getByLabel("계좌번호")).toHaveValue(ACCOUNT);
    await expect(step("account")).toHaveAttribute("data-done", "false");
    await step("account").getByLabel(/예금주/).fill("테스트");
    // The card also embeds the bank-name mapping table, which has its own save button.
    await step("account").locator("form").filter({ has: seller.getByLabel("계좌번호") }).getByRole("button", { name: "저장", exact: true }).click();
    await expect(step("account")).toHaveAttribute("data-done", "true");

    await step("kakaopay").getByRole("button", { name: "설정 열기" }).click();
    await step("kakaopay").getByLabel("송금 QR 이미지 선택").setInputFiles({ name: "kakao.png", mimeType: "image/png", buffer: kakaoPng });
    await expect(step("kakaopay")).toHaveAttribute("data-done", "true", { timeout: 20_000 });
    await shot(seller, "settings-payment-qr");

    await step("autolock").getByLabel(/자동 잠금 시간/).fill("240");
    await step("autolock").getByRole("button", { name: "저장", exact: true }).click();
    await expect(step("autolock")).toHaveAttribute("data-done", "true");
    await expect(seller.getByRole("status").filter({ hasText: "5개 중 4개 완료" })).toBeVisible();
    await expect(seller.locator("button.sales-product")).toHaveCount(0);

    // Last open item: the pairing panel opens on its own and the guide closes once a tablet pairs.
    await expect(step("display").getByRole("heading", { name: "구매자 디스플레이 연결" }).last()).toBeVisible();
    await shot(seller, "setup-guide-display", [step("display").getByLabel("네트워크 주소"), step("display").locator("code.settings-code")]);
    // The E2E server listens on 127.0.0.1 only, so the LAN pairing button is disabled; pair through the API instead.
    const code = (await api(seller, "POST", "/api/displays/pairing", {})).body.code as string;
    displayCtx = await browser.newContext({ viewport: VIEWPORTS.tabletLandscape });
    await offline(displayCtx);
    display = await displayCtx.newPage();
    await display.goto("/display");
    await display.getByRole("textbox").first().fill(code);
    await display.getByRole("button", { name: "연결하기" }).click();
    await expect(display.getByText("어서 오세요! 방문해 주셔서 감사합니다.")).toBeVisible();
    await noHorizontalScroll(display);
    await shot(display, "display-welcome-landscape");

    await expect(seller.locator("button.sales-product").first()).toBeVisible();
    await expect(seller.getByText("준비를 마쳤습니다. 판매를 시작하세요.")).toBeVisible();
    await expect(seller.locator("button.sales-product:not(.sales-custom-card)")).toHaveCount(20);
    await expect(seller.locator("button.sales-custom-card")).toHaveCount(1);
    await expect(seller).toHaveURL(/\/pos$/);
  });

  test("once set up, reloading goes straight to sales and a missing account shows the warning", async () => {
    await seller.reload();
    await expect(seller.locator("button.sales-product").first()).toBeVisible();
    await expect(seller.getByRole("heading", { name: "판매를 시작하기 전에 준비해 주세요" })).toHaveCount(0);

    // Removing the account mid-session must not bring the guide back.
    const saved = (await api(seller, "GET", "/api/settings")).body.account;
    expect((await api(seller, "PATCH", "/api/settings/account", { accountNo: "", tossBank: "", bankLabel: "", holder: "" })).status).toBe(200);
    expect((await api(seller, "DELETE", "/api/settings/payment-qr/kakaopay")).status).toBe(200);
    await seller.locator("button.sales-product", { hasText: "일러스트 엽서" }).click();
    await seller.getByRole("button", { name: "계좌이체", exact: true }).click();
    await expect(display.getByRole("region", { name: "계좌이체 안내" })).toBeVisible();
    await expect(display.getByText("판매자에게 송금 계좌를 문의해 주세요.")).toBeVisible();
    await expect(display.locator(".display-root")).toContainText("1,000원");
    await expect(seller.getByText(/계좌 정보가 없어/)).toBeVisible();
    await expect(seller.getByRole("heading", { name: "판매를 시작하기 전에 준비해 주세요" })).toHaveCount(0);
    await shot(display, "display-transfer-unconfigured");
    await api(seller, "POST", "/api/cart/clear", {});
    await api(seller, "PATCH", "/api/settings/account", { accountNo: saved.accountNo, tossBank: saved.tossBank, bankLabel: saved.bankLabel, holder: saved.holder });
  });

  test("settings: upload Toss and KakaoPay QR images, then account + both QRs appear on the display", async () => {
    // Upload before reloading: with the KakaoPay QR still missing, a fresh page load would show the setup guide again.
    const kakaoPng = await QRCode.toBuffer(KAKAO_LINK, { margin: 4, scale: 8 });
    await seller.getByRole("link", { name: "설정" }).click();
    await seller.getByRole("button", { name: /계좌 및 토스 QR/ }).first().click();
    await seller.getByLabel("송금 QR 이미지 선택").setInputFiles({ name: "kakao.png", mimeType: "image/png", buffer: kakaoPng });
    await expect(seller.getByText("카카오페이 QR을 등록했습니다.")).toBeVisible({ timeout: 20_000 });
    await expect(seller.getByRole("img", { name: "등록된 카카오페이 송금 QR" })).toBeVisible();
    await expect(seller.getByLabel("계좌번호")).toHaveValue(ACCOUNT);
    await seller.goto("/pos");
    await expect(seller.locator("button.sales-product").first()).toBeVisible();

    await seller.locator("button.sales-product", { hasText: "머그컵" }).click();
    await seller.getByRole("button", { name: "계좌이체", exact: true }).click();
    const transfer = display.getByRole("region", { name: "계좌이체 안내" });
    await expect(transfer).toBeVisible();
    await expect(transfer).toContainText("30,000원");
    await expect(transfer).toContainText(ACCOUNT);
    await expect(transfer).toContainText("테스트");
    expect(await qrOnScreen(display, 'img[alt="토스 송금 QR 코드"]')).toContain("amount=30000&");
    expect(await qrOnScreen(display, 'img[alt="카카오페이 송금 QR 코드"]')).toBe(KAKAO_LINK);
    await noHorizontalScroll(display);
    await shot(display, "display-transfer-both-landscape");
    await display.setViewportSize(VIEWPORTS.tabletPortrait);
    await noHorizontalScroll(display);
    await shot(display, "display-transfer-both-portrait");
    await display.setViewportSize(VIEWPORTS.tabletLandscape);
    await api(seller, "POST", "/api/cart/clear", {});
  });

  test("scenario H: transfer QR follows every cart change on both screens", async () => {
    const card = (name: string) => seller.locator("button.sales-product", { hasText: name });
    await card("일러스트 엽서").click();
    await card("일러스트 엽서").click();
    await card("머그컵").click();
    await seller.getByRole("button", { name: "계좌이체", exact: true }).click();
    await expect(seller.locator(".sales-total")).toContainText("32,000원");
    await expect(display.locator(".display-root")).toContainText("32,000원");
    const link32 = await qrOnScreen(display, 'img[alt="토스 송금 QR 코드"]');
    expect(link32).toBe(`supertoss://send?bank=${encodeURIComponent("카카오")}&accountNo=${ACCOUNT}&amount=32000&origin=qr`);
    await shot(seller, "pos-transfer-laptop");
    await shot(display, "display-transfer-landscape");

    // Add 18,000원 → 50,000원, then a 5,000원 order discount → 45,000원
    await card("스탠딩 키링").click();
    await card("스탠딩 키링").click();
    await card("스탠딩 키링").click();
    await expect(display.locator(".display-root")).toContainText("50,000원");
    expect(await qrOnScreen(display, 'img[alt="토스 송금 QR 코드"]')).toContain("amount=50000");
    await api(seller, "PATCH", "/api/cart", { orderDiscount: { type: "amount", value: 5_000 } });
    await expect(display.locator(".display-root")).toContainText("45,000원");
    expect(await qrOnScreen(display, 'img[alt="토스 송금 QR 코드"]')).toBe(
      `supertoss://send?bank=${encodeURIComponent("카카오")}&accountNo=${ACCOUNT}&amount=45000&origin=qr`,
    );
  });

  test("scenario K: cash hides the QR; switching back regenerates it for the current total", async () => {
    await seller.getByRole("button", { name: "현금", exact: true }).click();
    await expect(display.locator('img[alt="토스 송금 QR 코드"]')).toHaveCount(0);
    await expect(display.getByText("0000123456789")).toHaveCount(0);
    await seller.getByLabel("받은 금액").fill("50000");
    await expect(display.locator(".display-root")).toContainText("5,000원");
    await shot(seller, "pos-cash-laptop");
    await shot(display, "display-cash-landscape");
    await seller.getByRole("button", { name: "계좌이체", exact: true }).click();
    expect(await qrOnScreen(display, 'img[alt="토스 송금 QR 코드"]')).toContain("amount=45000");
  });

  test("scenario J: checkout shows thanks, then a new order never shows the old QR", async () => {
    await seller.getByRole("button", { name: "판매 완료" }).click();
    await seller.locator("dialog[open]").getByRole("button", { name: "판매 완료" }).click();
    await expect(seller.locator(".sales-total")).toContainText("0원");
    await expect(display.locator(".display-root")).toContainText("구매해 주셔서 감사합니다");
    await expect(display.locator(".display-root")).toContainText("45,000원");
    await shot(display, "display-thanks-landscape");
    await seller.locator("button.sales-product", { hasText: "일러스트 엽서" }).click();
    await expect(display.locator(".display-root")).toContainText("1,000원");
    // New cart starts without a payment method, so neither the old nor any QR may be visible yet.
    await expect(display.locator('img[alt="토스 송금 QR 코드"]')).toHaveCount(0);
    await seller.getByRole("button", { name: "계좌이체", exact: true }).click();
    expect(await qrOnScreen(display, 'img[alt="토스 송금 QR 코드"]')).toContain("amount=1000&");
  });

  test("scenario E: display reconnect restores the latest cart and QR", async () => {
    await display.close();
    await seller.locator("button.sales-product", { hasText: "캐릭터 스티커" }).click();
    await expect(seller.locator(".sales-total")).toContainText("3,000원");
    display = await displayCtx.newPage();
    await display.goto("/display");
    await expect(display.locator(".display-root")).toContainText("3,000원");
    expect(await qrOnScreen(display, 'img[alt="토스 송금 QR 코드"]')).toContain("amount=3000&");
  });

  test("custom item via the 기타 modal", async () => {
    await seller.keyboard.press("F4");
    const dlg = seller.locator("dialog[open]");
    await expect(dlg).toBeVisible();
    await dlg.getByLabel("상품명").fill("현장 판매 상품");
    await dlg.getByLabel("단가 (원)").fill("12000");
    await shot(seller, "pos-custom-item");
    await dlg.getByRole("button", { name: "추가", exact: true }).click();
    await expect(seller.locator(".sales-total")).toContainText("15,000원");
    await seller.getByRole("button", { name: "판매 완료" }).click();
    await seller.locator("dialog[open]").getByRole("button", { name: "판매 완료" }).click();
    await expect(seller.locator(".sales-total")).toContainText("0원");
  });

  test("images OFF removes image boxes", async () => {
    await seller.getByRole("switch", { name: "이미지" }).click();
    await expect(seller.locator(".sales-product-image")).toHaveCount(0);
    await shot(seller, "pos-images-off-laptop");
    await seller.getByRole("switch", { name: "이미지" }).click();
    await expect(seller.locator(".sales-product-image").first()).toBeVisible();
  });

  test("sales history, refund dialog and stats screens render", async () => {
    await seller.getByRole("link", { name: "판매 내역" }).click();
    // The checkout toast also contains an order number, so only the list's order buttons are targeted.
    const orderLink = seller.locator("button.orders-link").filter({ visible: true }).first();
    await expect(orderLink).toBeVisible();
    await shot(seller, "orders-list-laptop");
    await orderLink.click();
    await expect(seller.getByRole("button", { name: /판매 수정/ }).first()).toBeVisible();
    await shot(seller, "order-detail-laptop");
    await seller.getByRole("button", { name: "환불", exact: true }).first().click();
    await shot(seller, "order-refund-dialog");
    await seller.keyboard.press("Escape");
    await seller.getByRole("button", { name: /판매 수정/ }).first().click();
    await shot(seller, "order-revise-dialog");
    await seller.keyboard.press("Escape");
    // The order detail is itself a modal drawer; close it before using the top navigation.
    while ((await seller.locator("dialog[open]").count()) > 0) {
      await seller.keyboard.press("Escape");
      await seller.waitForTimeout(150);
    }

    await seller.getByRole("link", { name: "통계" }).click();
    await expect(seller.getByText("최종 순매출").filter({ visible: true }).first()).toBeVisible();
    await shot(seller, "stats-laptop");
    await seller.getByRole("link", { name: "정산" }).click();
    await expect(seller.getByText("최종 순매출").filter({ visible: true }).first()).toBeVisible();
    await shot(seller, "settlement-laptop");
    await seller.getByRole("link", { name: "상품 관리" }).click();
    await expect(seller.getByText("후드 집업").filter({ visible: true }).first()).toBeVisible();
    await shot(seller, "products-laptop");
    await seller.getByRole("link", { name: "설정" }).click();
    await shot(seller, "settings-laptop");
  });

  test("light and dark themes on key screens", async () => {
    for (const theme of ["light", "dark"] as const) {
      await seller.goto("/pos");
      await setTheme(seller, theme);
      await shot(seller, `pos-${theme}-laptop`);
      await seller.goto("/pos/stats");
      await expect(seller.getByText("최종 순매출").filter({ visible: true }).first()).toBeVisible();
      await shot(seller, `stats-${theme}-laptop`);
    }
  });

  test("viewport matrix: no horizontal scroll", async () => {
    test.setTimeout(150_000);
    for (const [name, vp] of Object.entries(VIEWPORTS)) {
      await seller.setViewportSize(vp);
      for (const route of ["/pos", "/pos/orders", "/pos/stats", "/pos/settlement", "/pos/products", "/pos/settings"]) {
        await seller.goto(route);
        await seller.waitForTimeout(400);
        await noHorizontalScroll(seller);
      }
      await seller.goto("/pos");
      await expect(seller.locator("button.sales-product").first()).toBeVisible();
      // Lazy images below the fold never load, so only wait for the ones in view.
      await seller.waitForFunction(() =>
        [...document.querySelectorAll<HTMLImageElement>(".sales-product-image img")]
          .filter((i) => i.getBoundingClientRect().top < innerHeight)
          .every((i) => i.complete),
      );
      await shot(seller, `pos-${name}`);
    }
    await seller.setViewportSize(VIEWPORTS.phone);
    await seller.goto("/pos");
    await seller.locator("button.sales-product", { hasText: "일러스트 엽서" }).click();
    await expect(seller.locator(".sales-mobile-bar")).toContainText("1,000원");
    await seller.locator(".sales-mobile-bar").getByRole("button", { name: /장바구니/ }).click();
    await shot(seller, "pos-phone-cart-sheet");
    await seller.keyboard.press("Escape");
    await api(seller, "POST", "/api/cart/clear", {});

    await display.setViewportSize(VIEWPORTS.tabletPortrait);
    await display.reload();
    await noHorizontalScroll(display);
    await shot(display, "display-portrait");
  });

  test("PNG reports (summary/detail × light/dark) are generated from the dedicated layout", async () => {
    await seller.setViewportSize(VIEWPORTS.laptop);
    await seller.goto("/pos/settlement");
    await expect(seller.getByText("최종 순매출").filter({ visible: true }).first()).toBeVisible();
    for (const [mode, theme] of [["요약", "라이트"], ["상세", "다크"]] as const) {
      await seller.getByRole("button", { name: "PNG 보고서" }).click();
      const dlg = seller.locator("dialog[open]");
      await dlg.getByRole("button", { name: mode, exact: true }).click();
      await dlg.getByRole("button", { name: theme, exact: true }).click();
      const [download] = await Promise.all([
        seller.waitForEvent("download", { timeout: 45_000 }),
        dlg.getByRole("button", { name: "PNG 다운로드" }).click(),
      ]);
      const file = path.join(SHOTS, `report-${download.suggestedFilename()}`);
      await download.saveAs(file);
      const png = PNG.sync.read(fs.readFileSync(file));
      expect(png.width).toBe(1920);
      expect(png.height).toBeGreaterThan(600);
      await expect(seller.locator("dialog[open]")).toHaveCount(0);
    }
  });

  test("offline: no request ever left localhost during the whole run", async () => {
    expect(external).toEqual([]);
  });
});
