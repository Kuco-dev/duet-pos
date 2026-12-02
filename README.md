# Duet POS

행사 굿즈 부스용 오프라인 듀얼 클라이언트 POS입니다. 노트북에서 실행되는 로컬 서버 하나에 판매자용 POS(노트북·스마트폰)와 구매자용 디스플레이(태블릿)가 연결됩니다. 설치 후에는 인터넷 없이 모든 기능을 사용할 수 있습니다.

- 빠른 상품 선택, 옵션(색상·디자인), 기타 상품, 항목·주문 할인
- 현금(거스름돈 계산)과 계좌이체(**토스 동적 송금 QR**, 금액 자동 입력 + 카카오페이 송금 QR)
- 판매자가 직접 누르는 판매 완료, 중복 판매 방지
- 판매 완료 후 수정, 결제수단 정정, 부분·전체 환불, 취소, 변경 이력
- 상품별·옵션별·결제수단별 통계, 최종 정산, PNG·Excel·CSV 내보내기
- 자동 백업, JSON 백업·복원, 데이터 무결성 검사
- 판매자 PIN 인증, 읽기 전용 구매자 디스플레이
- **판매 준비 안내**: 송금 계좌, 카카오페이 QR, 자동 잠금, 태블릿 연결을 마칠 때까지 단계별로 안내하고, 모두 마치면 판매 화면으로 넘어갑니다

> 자세한 사용 방법은 **[한국어 사용자 매뉴얼](docs/MANUAL.ko.md)** 을 참고하세요. 이 문서에는 핵심 내용만 요약합니다.

## 스크린샷

### 판매 준비 안내 (처음 실행)

처음 로그인했을 때 판매에 필요한 설정이 빠져 있으면 판매 화면 대신 이 안내가 나옵니다. 각 단계의 **설정 열기**로 그 자리에서 바로 입력하면 체크와 "완료"가 표시되고, 모든 단계를 마치면 판매 화면으로 자동으로 넘어갑니다. → [매뉴얼 3장](docs/MANUAL.ko.md#판매-준비-안내)

<table>
  <tr>
    <th>노트북</th>
    <th>스마트폰</th>
  </tr>
  <tr>
    <td valign="top"><img src="screenshots/e2e/setup-guide-laptop.png" width="520" alt="판매 준비 안내: 5개 중 1개 완료, 판매자 PIN 설정은 완료, 송금 계좌 등록과 카카오페이 송금 QR 등록은 설정 열기 버튼 표시"></td>
    <td valign="top"><img src="screenshots/e2e/setup-guide-phone.png" height="480" alt="스마트폰에서 본 판매 준비 안내"></td>
  </tr>
</table>

### 구매자 디스플레이 (태블릿)

<table>
  <tr>
    <th>계좌이체</th>
    <th>현금</th>
    <th>판매 완료</th>
  </tr>
  <tr>
    <td><img src="screenshots/e2e/display-transfer-both-landscape.png" width="260" alt="계좌이체 화면: 결제 금액, 계좌정보, 토스·카카오페이 송금 QR"></td>
    <td><img src="screenshots/e2e/display-cash-landscape.png" width="260" alt="현금 결제 화면: 구매 내역, 받은 금액, 거스름돈"></td>
    <td><img src="screenshots/e2e/display-thanks-landscape.png" width="260" alt="판매 완료 후 감사 화면"></td>
  </tr>
</table>

### 판매자 POS (노트북)

<table>
  <tr>
    <th>판매</th>
    <th>주문 상세</th>
    <th>통계</th>
  </tr>
  <tr>
    <td><img src="screenshots/e2e/pos-transfer-laptop.png" width="260" alt="판매 화면: 상품 목록과 장바구니, 계좌이체 선택 시 토스·카카오페이 QR 미리보기"></td>
    <td><img src="screenshots/e2e/order-detail-laptop.png" width="260" alt="주문 상세: 판매 수정, 결제수단 정정, 환불, 취소"></td>
    <td><img src="screenshots/e2e/stats-dark-laptop.png" width="260" alt="통계 화면(다크 테마): 순매출, 시간대별 매출, 상품별 매출"></td>
  </tr>
</table>

### 스마트폰 · 태블릿 세로

<table>
  <tr>
    <th>스마트폰 판매</th>
    <th>스마트폰 장바구니</th>
    <th>태블릿 세로 계좌이체</th>
  </tr>
  <tr>
    <td><img src="screenshots/e2e/pos-phone.png" height="480" alt="스마트폰 판매 화면"></td>
    <td><img src="screenshots/e2e/pos-phone-cart-sheet.png" height="480" alt="스마트폰 장바구니와 결제수단 선택"></td>
    <td><img src="screenshots/e2e/display-transfer-both-portrait.png" height="480" alt="세로로 둔 태블릿의 계좌이체 화면"></td>
  </tr>
</table>

화면의 상품, 계좌번호(`0000123456789`), QR은 자동 테스트가 만든 예시 데이터입니다. 스크린샷은 `npm run test:e2e`를 실행하면 `screenshots/e2e/`에 다시 만들어집니다.

## 빠른 시작

| 단계 | 방법 | 매뉴얼 |
|---|---|---|
| 설치 | Node.js 22.18 이상 설치 후 `install.bat` 실행 | [1장](docs/MANUAL.ko.md#1-설치-인터넷이-필요한-유일한-단계) |
| 실행 | `start.bat` → 판매자 화면이 자동으로 열립니다 | [2장](docs/MANUAL.ko.md#2-실행과-종료) |
| PIN 설정 | 처음 실행 시 노트북에서 6~8자리 PIN 설정 (기본 PIN 없음) | [3장](docs/MANUAL.ko.md#3-판매자-pin) |
| 판매 준비 | 계좌·카카오페이 QR·자동 잠금·태블릿 연결이 빠져 있으면 안내가 나오고, 모두 마치면 판매 화면으로 넘어갑니다 | [3장](docs/MANUAL.ko.md#판매-준비-안내) |
| 태블릿 연결 | 설정 → 구매자 디스플레이 → 연결 QR 스캔 | [5장](docs/MANUAL.ko.md#5-구매자-디스플레이태블릿-연결) |
| 스마트폰 접속 | 같은 네트워크에서 `http://노트북IP:4848/pos` 접속 후 PIN 로그인 | [2장](docs/MANUAL.ko.md#2-실행과-종료) |
| 종료 | POS 창에서 `Ctrl + C` 또는 `stop.bat` | [2장](docs/MANUAL.ko.md#2-실행과-종료) |
| 백업 | `backup.bat` (USB: `backup.bat --to=E:\경로`) | [12장](docs/MANUAL.ko.md#12-백업과-복원) |
| PIN 분실 | `reset-pin.bat` (판매 데이터는 유지) | [3장](docs/MANUAL.ko.md#3-판매자-pin) |

## 네트워크

- 노트북·태블릿·스마트폰을 **같은 Wi-Fi 또는 핫스팟**에 연결합니다. 인터넷은 필요하지 않습니다.
- 개인 스마트폰 핫스팟, Windows 모바일 핫스팟, 인터넷 없는 공유기 모두 사용할 수 있습니다.
- 태블릿이 접속되지 않으면 Windows 방화벽에서 **Node.js를 개인 네트워크에 허용**하세요. 방화벽 전체를 끌 필요는 없습니다. → [4장](docs/MANUAL.ko.md#windows-방화벽-때문에-태블릿이-연결되지-않을-때)
- 행사장 공용 Wi-Fi에서 직접 운영하는 것은 권장하지 않습니다. 로컬 HTTP 통신이므로 신뢰할 수 있는 네트워크를 사용하세요.
- 설정 → 보안에서 LAN 접속을 끄면 노트북에서만 접속할 수 있습니다.
- 인터넷으로 접속하려면 이 노트북에서 HTTPS 터널(예: Cloudflare Tunnel)을 `http://127.0.0.1:4848`로 연결하세요. 4848 포트를 직접 공개하지 마세요. 공개 전 확인 사항은 [4장](docs/MANUAL.ko.md#인터넷으로-접속하기-https-터널)을 참고하세요.

## 토스 동적 송금 QR

설정 → 계좌 및 토스 QR에서 은행, 계좌번호, 예금주를 입력하면 다음 형식의 QR을 노트북에서 직접 만듭니다(외부 API 없음).

```text
supertoss://send?bank=BANK_NAME&accountNo=ACCOUNT_NUMBER&amount=TOTAL_AMOUNT&origin=qr
```

- `amount`는 기본으로 켜져 있으며, 할인까지 반영된 최종 결제 금액이 들어갑니다.
- 상품·수량·단가·할인이 바뀌면 구매자 화면의 금액과 QR이 같은 서버 상태로 함께 갱신됩니다.
- 현금 선택, 판매 완료, 장바구니 비우기, 연결 끊김 시 이전 QR은 표시되지 않습니다.
- 금액 자동 입력은 실제 토스 앱에서 확인된 형식이지만 공식 공개 규격은 아닙니다. 동작하지 않는 기기에서는 "금액 포함"을 끄거나, 화면에 표시된 계좌로 직접 송금하도록 안내하세요. → [7장](docs/MANUAL.ko.md#7-계좌정보와-토스-동적-송금-qr)
- 토스 앱에서 저장한 송금 QR 이미지를 올리면 은행과 계좌번호가 자동으로 채워집니다. 카카오페이 송금 QR 이미지를 올리면 구매자 화면에 함께 표시합니다(카카오페이 QR에는 금액이 들어가지 않습니다).
- 계좌이체를 선택하면 구매자 화면이 결제 금액, 계좌정보, 송금 QR을 크게 보여 주는 계좌이체 화면으로 바뀝니다.
- POS는 실제 입금 여부를 확인하지 않습니다. 판매자가 입금을 확인한 뒤 판매 완료를 누릅니다.

## 판매 업무 요약

| 작업 | 위치 | 매뉴얼 |
|---|---|---|
| 판매, 기타 상품, 할인, 판매 완료 | 판매 | [8장](docs/MANUAL.ko.md#8-판매하기) |
| 판매 수정, 결제수단 정정, 환불, 취소 | 판매 내역 → 주문 선택 | [9장](docs/MANUAL.ko.md#9-판매-완료-이후-수정취소환불) |
| 통계, 최종 정산 | 통계 / 정산 | [10장](docs/MANUAL.ko.md#10-통계와-정산) |
| PNG, Excel, CSV 내보내기 | 정산 / 통계 | [11장](docs/MANUAL.ko.md#11-내보내기) |
| 상품·옵션·가격·이미지 관리 | 상품 관리 | - |
| 부스 로고, 구매자 화면 테마·문구 | 설정 → 일반 / 구매자 디스플레이 | [6장](docs/MANUAL.ko.md#6-부스-정보와-로고) |
| 연결 장애 대응 | - | [13장](docs/MANUAL.ko.md#13-연결-장애-대응) |
| 행사 시작 전 점검표 | - | [14장](docs/MANUAL.ko.md#14-행사-시작-전-점검표) |

## 데이터 위치

| 구분 | 경로 |
|---|---|
| 판매 데이터베이스 | `%LOCALAPPDATA%\DuetPOS\production\pos.sqlite` |
| 업로드 이미지·로고 | `%LOCALAPPDATA%\DuetPOS\production\media\` |
| 자동·수동 백업 | `%LOCALAPPDATA%\DuetPOS\production\backups\` |

데이터는 프로그램 폴더와 분리되어 있으므로 프로그램을 다시 설치하거나 업데이트해도 판매 기록이 유지됩니다. 개발(`development`)과 테스트(`test`) 환경은 별도 폴더를 사용하며, 테스트 주문이 운영 통계에 섞이지 않습니다. `POS_DATA_DIR` 환경 변수로 위치를 바꿀 수 있습니다.

## 개발자 정보

### 기술 스택

| 영역 | 선택 | 이유 |
|---|---|---|
| 런타임 | Node.js 22.18+ (TypeScript 직접 실행) | 별도 빌드 없이 서버 실행, Windows 설치가 간단합니다. |
| 서버 | Fastify 5, @fastify/websocket | REST + WebSocket을 한 프로세스에서 처리합니다. |
| DB | SQLite (`node:sqlite` 내장 모듈) | 네이티브 모듈 컴파일이 필요 없고 온라인 백업 API를 제공합니다. WAL + `synchronous=FULL`로 판매 직후 전원이 꺼져도 커밋된 판매는 보존됩니다. |
| 화면 | React 19, Vite, 일반 CSS | 오프라인 빌드 결과물을 서버가 직접 제공합니다. |
| 기타 | qrcode, recharts, exceljs, html-to-image, sharp, Pretendard | 모두 로컬에서 동작합니다. |

권장 구성(별도 SQLite 드라이버)에서 `node:sqlite`로 바꾼 이유: 행사용 노트북에 C++ 빌드 도구 없이 설치할 수 있고, 실행 중인 WAL 데이터베이스의 일관된 스냅샷을 만드는 백업 API가 포함되어 있습니다. Node에서 아직 실험 기능으로 표시되므로 사용 범위를 `prepare/run/get/all/exec/backup`으로 제한했습니다.

### 명령어

```bash
npm ci                  # 의존성 설치
npm run build           # 화면 빌드 (dist/)
npm start               # 운영 모드 실행
npm run dev:server      # 개발 서버 (development 데이터)
npm run dev:web         # Vite 개발 서버 (localhost:5173, /api 프록시)
npm run typecheck       # 타입 검사
npm test                # 단위·통합 테스트 (Vitest, 임시 데이터 폴더 사용)
npm run test:e2e        # 브라우저 테스트 (Playwright + 설치된 Edge)
```

### 설계 결정

- **서버가 최종 기준**: 장바구니는 SQLite에 저장되고, 모든 금액은 서버에서 다시 계산합니다. 구매자 화면은 서버가 만든 상태(`seq` 번호 포함)만 표시합니다.
- **금액 계산**: 원 단위 정수, 비율 할인은 반올림, 주문 할인은 최대 잔여 방식으로 상품별 배분해 합계가 정확히 일치합니다. 부분 환불은 누적 반올림으로 여러 번 나눠도 상품 판매 금액을 넘지 않습니다.
- **중복 판매 방지**: 요청 키(Idempotency Key) + 장바구니당 주문 1개 제약.
- **판매 수정**: 주문 번호를 유지하고 차수별 스냅샷을 남깁니다. 차액은 입력 오류 정정 / 실제 수납·반환 / 미정산 중 하나로 기록합니다.
- **수납 장부**: 판매자가 기록한 수납·반환 내역(`payments`)은 수정하지 않고, 정정 시 무효 처리 후 새로 기록합니다. 금융기관 결제 상태는 저장하지 않습니다.
- **통계 일관성**: 대시보드·정산·PNG·CSV·Excel이 같은 집계 함수를 사용하며, 주문 합계·상품 합계·수납 합계를 교차 검증합니다.
- **집계 기준일**: 수정·환불·수납 기록은 모두 원래 주문의 판매 시각 기준으로 집계합니다. 기간별 합계가 서로 맞도록 하기 위한 선택입니다.
- **보안**: scrypt PIN 해시, 로그인 시도 제한(PIN 확인은 한 번에 하나씩, 인터넷·LAN·노트북을 따로 집계), SameSite=Strict 쿠키(HTTPS에서는 Secure), CSRF 헤더, Origin 검사, 읽기 전용 디스플레이 토큰, 일회용 연결 QR, 업로드 이미지 재인코딩, 미디어 경로 화이트리스트, 계좌번호는 감사 로그에 마스킹.
- **터널 접속 구분**: 같은 노트북의 터널은 루프백으로 연결되므로 소켓 주소만으로는 "노트북에서 직접 연 요청"인지 알 수 없습니다. 전달 헤더(`CF-Connecting-IP`, `X-Forwarded-*` 등)가 있거나 `Host`가 이 노트북의 주소가 아니면 원격 접속으로 취급하고, PIN 최초 설정과 종료를 거부합니다. 전달 헤더의 값은 요청이 이 노트북에서 왔을 때만 믿습니다.
- **백업 정책**: 인증 정보(PIN 해시, 세션)는 백업에 포함하지 않습니다. 복원은 임시 DB에서 무결성 검사를 통과해야 진행되며, 복원 전 스냅샷을 자동으로 만듭니다.

### 저장소에 포함하지 않는 파일

실제 판매 DB, 백업, 정산 보고서, 계좌정보, PIN 해시, 세션 토큰은 `.gitignore`로 제외하며, 모두 `%LOCALAPPDATA%\DuetPOS`에만 저장됩니다. 처음 실행하면 예시 상품 20종과 기타 상품이 사진 없이 등록됩니다. 상품 이름·가격·옵션·사진은 상품 관리에서 바꾸세요.

## 라이선스

[MIT](LICENSE)
