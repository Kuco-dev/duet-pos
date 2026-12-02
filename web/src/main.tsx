import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "pretendard/dist/web/static/pretendard.css";
import "./styles/tokens.css";
import "./styles/base.css";

const SellerApp = lazy(() => import("./seller/SellerApp.tsx"));
const DisplayApp = lazy(() => import("./display/DisplayApp.tsx"));

const isDisplay = location.pathname.startsWith("/display");
document.documentElement.dataset.app = isDisplay ? "display" : "seller";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={<div className="boot">불러오는 중…</div>}>{isDisplay ? <DisplayApp /> : <SellerApp />}</Suspense>
  </StrictMode>,
);
