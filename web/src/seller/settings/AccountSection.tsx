import { useState } from "react";
import { Download, Plus, Trash2, Upload } from "lucide-react";
import type { AccountSettings, AllSettings, BankMapEntry } from "@shared/types.ts";
import { createTossTransferLink, isValidAccountNo, normalizeAccountNo } from "@shared/toss.ts";
import { Button, ConfirmDialog, EmptyState, IconButton, Input, MoneyInput, Panel, Select, Spinner, Toggle } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { useSeller } from "../store.tsx";
import { CopyButton, MAX_AMOUNT, SettingsForm, useQrImage, useSettingsDraft } from "./controls.tsx";

export function AccountSection({ account, bankMap }: { account: AccountSettings; bankMap: BankMapEntry[] }) {
  const { reloadSettings, reportError, toast } = useSeller();
  const form = useSettingsDraft("account", account);
  const { value } = form;
  const [pendingQr, setPendingQr] = useState<"upload" | "delete" | null>(null);
  const [dragging, setDragging] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [checkHolder, setCheckHolder] = useState(false);
  const qrBusy = pendingQr !== null || form.busy;
  const holderMissing = checkHolder && !value.holder.trim();
  const [emptyAmount, setEmptyAmount] = useState(false);
  const normalized = normalizeAccountNo(value.accountNo);
  const validAccount = isValidAccountNo(normalized);
  const validAmount = !emptyAmount && value.testAmount >= 1 && value.testAmount <= MAX_AMOUNT;
  const bankIndex = bankMap.findIndex((entry) => entry.label === value.bankLabel && entry.tossBank === value.tossBank);
  const link = value.tossQrEnabled && validAccount && validAmount && value.tossBank.trim()
    ? createTossTransferLink({ bank: value.tossBank, accountNo: normalized, amount: value.testAmount, includeAmount: value.includeAmount }) : null;
  const { png, failed } = useQrImage(link);

  async function uploadPaymentQr(file: File) {
    if (qrBusy) return;
    setPendingQr("upload");
    try {
      const { kind } = await api.upload<{ kind: "toss" | "kakaopay"; settings: AllSettings }>("/api/settings/payment-qr", file);
      await reloadSettings();
      if (kind === "toss") {
        form.reset(["bankLabel", "tossBank", "accountNo"]);
        setCheckHolder(true);
        toast("토스 QR에서 은행과 계좌번호를 불러왔습니다. 예금주를 확인하세요.", "success");
      } else toast("카카오페이 QR을 등록했습니다.", "success");
    } catch (error) { reportError(error); }
    finally { setPendingQr(null); }
  }

  async function deleteKakaoPayQr() {
    if (qrBusy) return;
    setPendingQr("delete");
    try {
      await api.del<AllSettings>("/api/settings/payment-qr/kakaopay");
      await reloadSettings();
      setConfirmDelete(false);
      toast("카카오페이 QR을 삭제했습니다.", "success");
    } catch (error) { reportError(error); }
    finally { setPendingQr(null); }
  }

  return <>
    <Panel title="계좌 및 토스 QR">
      <section className="settings-payment-qr" aria-labelledby="payment-qr-heading">
        <h3 id="payment-qr-heading">송금 QR 이미지 등록</h3>
        <div className="settings-qr-drop" data-dragging={dragging} aria-busy={pendingQr === "upload"} onDragOver={(event) => {
          event.preventDefault();
          event.dataTransfer.dropEffect = qrBusy ? "none" : "copy";
          if (!qrBusy) setDragging(true);
        }} onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
        }} onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) void uploadPaymentQr(file);
        }}>
          <Upload size={20} aria-hidden="true" />
          <p className="settings-note" id="payment-qr-upload-note">토스 또는 카카오페이 송금 QR 이미지를 올리세요.</p>
          <Input type="file" accept="image/*" aria-label="송금 QR 이미지 선택" aria-describedby="payment-qr-upload-note" disabled={qrBusy} onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void uploadPaymentQr(file);
          }} />
          {pendingQr === "upload" && <p className="settings-note" role="status">송금 QR을 등록하고 있습니다.</p>}
        </div>
        {account.kakaoPayQrPath && <div className="settings-kakao-preview">
          <img className="settings-qr" src={`/media/${account.kakaoPayQrPath}`} alt="등록된 카카오페이 송금 QR" />
          <div>
            <h3>카카오페이 QR</h3>
            <p className="settings-note">카카오페이 QR에는 금액이 들어가지 않습니다. 구매자가 금액을 직접 입력합니다.</p>
            <Button size="sm" disabled={qrBusy} onClick={() => setConfirmDelete(true)}><Trash2 size={16} />삭제</Button>
          </div>
        </div>}
      </section>
      <p className="settings-note">이 계좌정보는 설정에 따라 구매자 디스플레이에 표시됩니다. 행사 전에 실기기의 토스 앱으로 QR을 스캔해 실제 입금 계좌와 금액을 확인하세요.</p>
      <SettingsForm busy={form.busy} disabled={qrBusy || !form.dirty || (!!normalized && !validAccount) || !validAmount} onSave={() => void form.save()}>
        <div className="settings-fields">
          <Select label="은행 선택" value={bankIndex < 0 ? "" : bankIndex} onChange={(event) => {
            if (event.currentTarget.value === "") return;
            const entry = bankMap[Number(event.currentTarget.value)];
            if (entry) form.update({ bankLabel: entry.label, tossBank: entry.tossBank });
          }}><option value="" disabled>직접 입력</option>{bankMap.map((entry, index) => <option key={index} value={index}>{entry.label}</option>)}</Select>
          <Input label="표시용 은행명" maxLength={30} value={value.bankLabel} onChange={(event) => form.update({ bankLabel: event.currentTarget.value })} />
          <Input label="토스 딥링크용 은행명" maxLength={30} value={value.tossBank} onChange={(event) => form.update({ tossBank: event.currentTarget.value })} />
          <div className="settings-holder" data-check={holderMissing}>
            <Input label={holderMissing ? "예금주 (확인 필요)" : "예금주"} maxLength={30} value={value.holder} aria-describedby={holderMissing ? "payment-qr-holder-note" : undefined} onChange={(event) => form.update({ holder: event.currentTarget.value })} />
            {holderMissing && <p className="settings-note" id="payment-qr-holder-note" role="status">예금주를 확인한 뒤 입력하세요.</p>}
          </div>
          <Input label="계좌번호" inputMode="tel" maxLength={40} value={value.accountNo} aria-invalid={!!normalized && !validAccount} onChange={(event) => form.update({ accountNo: event.currentTarget.value })} />
          <MoneyInput label="테스트 금액 (원)" value={emptyAmount ? null : value.testAmount} onChange={(testAmount) => { setEmptyAmount(testAmount === null); if (testAmount !== null) form.update({ testAmount }); }} />
        </div>
        <div className="settings-actions"><span>정규화된 계좌번호: <code>{normalized || "미입력"}</code></span><CopyButton text={validAccount ? normalized : ""} label="계좌번호 복사" /></div>
        {!validAccount && (value.tossQrEnabled || !!normalized) && <p className={normalized ? "settings-error" : "settings-note"} role="status">계좌번호는 숫자 6~20자리로 입력하세요.</p>}
        {!validAmount && <p className="settings-error" role="status">테스트 금액은 1원부터 100,000,000원까지 입력하세요.</p>}
        <div className="settings-toggles">
          <Toggle label="토스 QR 사용" checked={value.tossQrEnabled} onChange={(tossQrEnabled) => form.update({ tossQrEnabled })} />
          <Toggle label="금액 포함" checked={value.includeAmount} onChange={(includeAmount) => form.update({ includeAmount })} />
        </div>
        <p className="settings-note">금액 포함은 기본으로 켜져 있으며 실기기에서 자동 입력이 확인되었습니다. 특정 기기에서 작동하지 않으면 끄고 구매자가 금액을 직접 입력하도록 안내하세요.</p>
      </SettingsForm>
    </Panel>
    <ConfirmDialog open={confirmDelete} title="카카오페이 QR 삭제" danger loading={pendingQr === "delete"} confirmLabel="삭제" onClose={() => setConfirmDelete(false)} onConfirm={() => void deleteKakaoPayQr()}>
      <p>삭제하면 구매자 화면에 카카오페이 QR이 표시되지 않습니다.</p>
    </ConfirmDialog>
    <Panel title="토스 송금 QR 미리보기">
      {link ? <div className="settings-qr-layout">
        {png ? <img className="settings-qr" src={png} alt="테스트용 토스 송금 QR" /> : failed ? <p className="settings-error" role="status">QR을 생성하지 못했습니다.</p> : <Spinner label="토스 QR 생성 중" />}
        <div className="settings-form"><code className="settings-code">{link}</code><div className="settings-actions"><CopyButton text={link} label="딥링크 복사" /><Button disabled={!png} onClick={() => {
          if (!png) return;
          const anchor = document.createElement("a");
          anchor.href = png;
          anchor.download = `toss-qr-${value.testAmount}.png`;
          anchor.click();
        }}><Download size={16} />QR PNG 저장</Button></div></div>
      </div> : <EmptyState title="표시할 토스 QR이 없습니다." description={value.tossQrEnabled ? "유효한 계좌번호, 토스용 은행명, 테스트 금액을 입력하세요." : "토스 QR 사용이 꺼져 있습니다."} />}
    </Panel>
    <BankMapEditor bankMap={bankMap} />
  </>;
}

function BankMapEditor({ bankMap }: { bankMap: BankMapEntry[] }) {
  const { saveSettings, reportError, toast } = useSeller();
  const [draft, setDraft] = useState<{ key: string; entry: BankMapEntry }[] | null>(null);
  const [nextKey, setNextKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const rows = draft ?? bankMap.map((entry, index) => ({ key: `saved-${index}`, entry }));
  const value = rows.map(({ entry }) => entry);
  const dirty = JSON.stringify(value) !== JSON.stringify(bankMap);
  const invalid = value.some(({ label, tossBank }) => !label.trim() || !tossBank.trim());
  async function save() {
    setBusy(true);
    try {
      await saveSettings("bankMap", value);
      setDraft(null);
      toast("저장했습니다.", "success");
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  }
  return <Panel title="은행명 매핑">
    <SettingsForm busy={busy} disabled={!dirty || invalid} onSave={() => void save()}>
      <div role="table" aria-label="은행명 매핑" className="settings-bank-table">
        <div role="row" className="settings-bank-row settings-list-heading"><span role="columnheader">표시용 은행명</span><span role="columnheader">토스 딥링크용 은행명</span><span role="columnheader">관리</span></div>
        {rows.map(({ key, entry }, index) => <div key={key} role="row" className="settings-bank-row">
          {(["label", "tossBank"] as const).map((field) => <div role="cell" key={field}><Input required aria-label={`${index + 1}번 ${field === "label" ? "표시용 은행명" : "토스용 은행명"}`} maxLength={30} value={entry[field]} onChange={(event) => {
            const text = event.currentTarget.value;
            setDraft(rows.map((row) => row.key === key ? { ...row, entry: { ...entry, [field]: text } } : row));
          }} /></div>)}
          <div role="cell"><IconButton label={`${index + 1}번 매핑 제거`} onClick={() => setDraft(rows.filter((row) => row.key !== key))}><Trash2 size={17} /></IconButton></div>
        </div>)}
      </div>
      <Button size="sm" disabled={rows.length >= 50} onClick={() => { setDraft([...rows, { key: `new-${nextKey}`, entry: { label: "", tossBank: "" } }]); setNextKey(nextKey + 1); }}><Plus size={16} />매핑 추가</Button>
    </SettingsForm>
  </Panel>;
}