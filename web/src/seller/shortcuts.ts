export const SELLER_SHORTCUTS = [
  { keys: "/ / F2", label: "상품 검색" },
  { keys: "F4", label: "기타 상품 추가" },
  { keys: "F7", label: "현금 선택" },
  { keys: "F8", label: "계좌이체 선택" },
  { keys: "F9", label: "판매 완료 확인 열기" },
  { keys: "Alt + I", label: "상품 이미지 전환" },
  { keys: "Alt + 1~6", label: "판매자 메뉴 이동" },
  { keys: "Esc", label: "대화상자 또는 옵션 닫기" },
  { keys: "?", label: "단축키 보기" },
] as const;

export function shortcutsBlocked(event: KeyboardEvent) {
  return event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey
    || !!document.querySelector("dialog[open], [data-shortcut-modal]")
    || (event.target instanceof HTMLElement && (!!event.target.closest("input, textarea, select") || event.target.isContentEditable));
}