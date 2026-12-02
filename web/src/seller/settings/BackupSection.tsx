import { useEffect, useRef, useState } from "react";
import { Download, HardDriveDownload, RefreshCw, ShieldCheck } from "lucide-react";
import type { BackupFileInfo, BackupSettings, IntegrityReport } from "@shared/types.ts";
import { Badge, Button, ConfirmDialog, EmptyState, IconButton, Input, NumberInput, Panel, Toggle } from "../../components/ui.tsx";
import { api, download } from "../../lib/api.ts";
import { fullDateTime, num } from "../../lib/format.ts";
import { useSeller } from "../store.tsx";
import { SettingsForm, useSettingsDraft } from "./controls.tsx";

interface BackupList { files: BackupFileInfo[]; dir: string; lastAuto: { at: string; file: string } | null; lastError: string | null }
interface RestorePreview { createdAt: string; schemaVersion: number; counts: Record<string, number>; mediaFiles: number; containsAccountInfo: boolean }
interface RestoreResult { preRestoreBackup: string; report: IntegrityReport }

const kinds = { auto: "자동", manual: "수동", "pre-restore": "복원 전" };
const tableLabels: Record<string, string> = {
  settings: "설정", categories: "카테고리", products: "상품", product_variants: "상품 옵션",
  orders: "주문", order_items: "주문 상품", payments: "결제", refunds: "환불", refund_items: "환불 상품",
  carts: "장바구니", cart_items: "장바구니 상품", order_revisions: "주문 수정 이력", audit_log: "감사 기록",
};

function fileSize(size: number) {
  if (size < 1024) return `${num(size)} B`;
  const unit = size < 1024 ** 2 ? "KB" : "MB";
  return `${(size / (unit === "KB" ? 1024 : 1024 ** 2)).toLocaleString("ko-KR", { maximumFractionDigits: 1 })} ${unit}`;
}

export function BackupSection({ active, backup, timeZone, onRestored }: { active: boolean; backup: BackupSettings; timeZone: string; onRestored: () => void }) {
  const { reloadCatalog, reloadSettings, reportError, toast } = useSeller();
  const form = useSettingsDraft("backup", backup);
  const [empty, setEmpty] = useState({ interval: false, keep: false });
  const [backupList, setBackupList] = useState<BackupList | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [includeMedia, setIncludeMedia] = useState(true);
  const [candidate, setCandidate] = useState<{ file: File; preview: RestorePreview } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [restored, setRestored] = useState<RestoreResult | null>(null);
  const [integrity, setIntegrity] = useState<IntegrityReport | null>(null);
  const listRequestId = useRef(0);
  const { value } = form;
  const valid = !empty.interval && !empty.keep && value.autoBackupMinutes >= 0 && value.autoBackupMinutes <= 240 && value.keepCount >= 3 && value.keepCount <= 500;

  useEffect(() => {
    if (!active) return;
    let current = true;
    function load() {
      const requestId = ++listRequestId.current;
      void api.get<BackupList>("/api/backups").then((list) => {
        if (current && requestId === listRequestId.current) setBackupList(list);
      }).catch((error) => { if (current && requestId === listRequestId.current) reportError(error); });
    }
    load();
    const timer = window.setInterval(load, 30_000);
    return () => { current = false; window.clearInterval(timer); };
  }, [active, refresh, reportError]);

  async function perform(action: string, request: () => Promise<void>) {
    if (busy) return;
    setBusy(action);
    try { await request(); } catch (error) { reportError(error); }
    finally { setBusy(null); }
  }

  return <>
    <BackupPreferences form={form} empty={empty} setEmpty={setEmpty} valid={valid} blocked={busy === "restore"} />
    <Panel title="백업 파일">
      <div className="settings-form">
        <div className="settings-actions">
          <Button variant="primary" loading={busy === "manual"} disabled={!!busy} onClick={() => void perform("manual", async () => {
            const file = await api.post<BackupFileInfo>("/api/backups");
            setRefresh((version) => version + 1);
            toast(`백업을 만들었습니다: ${file.name}`, "success");
          })}><HardDriveDownload size={17} />지금 백업</Button>
          <Button disabled={!!busy} onClick={() => setRefresh((version) => version + 1)}><RefreshCw size={16} />새로 고침</Button>
        </div>
        <div>마지막 자동 백업: {backupList?.lastAuto ? <>{fullDateTime(backupList.lastAuto.at, timeZone)} · <code className="settings-code">{backupList.lastAuto.file}</code></> : backupList ? "아직 실행되지 않았습니다." : "확인 중"}</div>
        {backupList?.lastError && <p className="settings-error" role="status">자동 백업 오류: {backupList.lastError}</p>}
        {backupList?.dir && <div className="settings-form"><strong>백업 폴더</strong><code className="settings-code">{backupList.dir}</code></div>}
        <p className="settings-note">행사가 끝나면 최종 백업을 USB 드라이브에도 복사하세요.</p>
        {backupList && (backupList.files.length === 0 ? <EmptyState title="저장된 백업 파일이 없습니다." /> : <ul className="settings-list">{backupList.files.map((file) => <li key={file.name}>
          <div className="settings-list-item"><strong>{file.name}</strong><span>{fileSize(file.size)} · {fullDateTime(file.createdAt, timeZone)}</span></div>
          <Badge>{kinds[file.kind]}</Badge>
          <IconButton label={`${file.name} 다운로드`} disabled={!!busy} onClick={() => void perform("download", () => download(`/api/backups/${encodeURIComponent(file.name)}`, file.name))}><Download size={17} /></IconButton>
        </li>)}</ul>)}
      </div>
    </Panel>
    <Panel title="JSON 내보내기">
      <p className="settings-note">내보낸 파일에는 판매 내역과 등록된 계좌정보가 포함됩니다. 신뢰할 수 있는 위치에 보관하세요.</p>
      <div className="settings-actions">
        <Toggle label="이미지 포함" checked={includeMedia} disabled={!!busy} onChange={setIncludeMedia} />
        <Button loading={busy === "export"} disabled={!!busy} onClick={() => void perform("export", () => download(`/api/backup/export?media=${includeMedia ? 1 : 0}`, "pos-backup.json"))}><Download size={16} />JSON 내보내기</Button>
      </div>
    </Panel>
    <Panel title="JSON 복원">
      <div className="settings-form">
        <p className="settings-note">PIN은 백업에 포함되지 않습니다. 복원해도 현재 PIN은 유지됩니다.</p>
        <Input label="복원할 JSON 파일" type="file" accept=".json,application/json" disabled={!!busy || form.busy} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file) return;
          setCandidate(null);
          setRestored(null);
          void perform("preview", async () => setCandidate({ file, preview: await api.upload<RestorePreview>("/api/backup/preview", file) }));
        }} />
        {busy === "preview" && <p role="status">백업 파일을 검사하고 있습니다.</p>}
        {candidate && <>
          <h3>복원 미리보기</h3>
          <strong>{candidate.file.name}</strong>
          <dl className="settings-facts">
            <div><dt>백업 생성 시각</dt><dd>{fullDateTime(candidate.preview.createdAt, timeZone)}</dd></div>
            <div><dt>스키마 버전</dt><dd>{candidate.preview.schemaVersion}</dd></div>
            <div><dt>계좌정보</dt><dd>{candidate.preview.containsAccountInfo ? "포함" : "포함하지 않음"}</dd></div>
            <div><dt>이미지 파일</dt><dd>{num(candidate.preview.mediaFiles)}개</dd></div>
            {Object.entries(candidate.preview.counts).map(([table, count]) => <div key={table}><dt>{tableLabels[table] ?? table}</dt><dd>{num(count)}개</dd></div>)}
          </dl>
          <div className="settings-actions"><Button disabled={!!busy} onClick={() => setCandidate(null)}>파일 선택 취소</Button><Button variant="danger" disabled={!!busy || form.busy} onClick={() => setConfirm(true)}>복원</Button></div>
        </>}
        {restored && <div className="settings-form" role="status"><Badge tone="success">복원했습니다.</Badge><div>복원 전 백업: <code>{restored.preRestoreBackup}</code></div><IntegrityResult report={restored.report} timeZone={timeZone} /></div>}
      </div>
    </Panel>
    <Panel title="무결성 검사">
      <div className="settings-form">
        <div className="settings-actions"><Button loading={busy === "integrity"} disabled={!!busy} onClick={() => void perform("integrity", async () => {
          setIntegrity(null);
          setIntegrity(await api.get<IntegrityReport>("/api/integrity"));
        })}><ShieldCheck size={17} />무결성 검사</Button></div>
        {integrity && <IntegrityResult report={integrity} timeZone={timeZone} />}
      </div>
    </Panel>
    <ConfirmDialog open={confirm} title="현재 데이터를 복원하시겠습니까?" onClose={() => setConfirm(false)} danger loading={busy === "restore"} confirmLabel="현재 데이터 교체" onConfirm={() => {
      if (!candidate) return;
      void perform("restore", async () => {
        const result = await api.upload<RestoreResult>("/api/backup/restore", candidate.file);
        setRestored(result);
        setCandidate(null);
        setConfirm(false);
        setIntegrity(null);
        setEmpty({ interval: false, keep: false });
        form.reset();
        setRefresh((version) => version + 1);
        try { await Promise.all([reloadCatalog(), reloadSettings()]); }
        finally { onRestored(); }
        toast("데이터를 복원했습니다.", "success");
      });
    }}><p>현재 상품, 주문, 설정 데이터가 선택한 백업 내용으로 교체됩니다. 복원 전 백업은 자동으로 생성되며, 현재 PIN은 유지됩니다.</p></ConfirmDialog>
  </>;
}

function BackupPreferences({ form, empty, setEmpty, valid, blocked }: { form: ReturnType<typeof useSettingsDraft<"backup">>; empty: { interval: boolean; keep: boolean }; setEmpty: (value: { interval: boolean; keep: boolean }) => void; valid: boolean; blocked: boolean }) {
  return <Panel title="데이터 관리">
    <SettingsForm busy={form.busy} disabled={!form.dirty || !valid || blocked} onSave={() => void form.save()}>
      <div className="settings-fields">
        <NumberInput label="자동 백업 주기 (분, 0 = 끄기)" disabled={blocked} value={empty.interval ? null : form.value.autoBackupMinutes} onChange={(autoBackupMinutes) => {
          setEmpty({ ...empty, interval: autoBackupMinutes === null });
          if (autoBackupMinutes !== null) form.update({ autoBackupMinutes });
        }} />
        <NumberInput label="보관 개수 (3~500)" disabled={blocked} value={empty.keep ? null : form.value.keepCount} onChange={(keepCount) => {
          setEmpty({ ...empty, keep: keepCount === null });
          if (keepCount !== null) form.update({ keepCount });
        }} />
      </div>
      {!valid && <p className="settings-error" role="status">백업 주기는 0~240분, 보관 개수는 3~500개로 입력하세요.</p>}
    </SettingsForm>
  </Panel>;
}

function IntegrityResult({ report, timeZone }: { report: IntegrityReport; timeZone: string }) {
  return <div className="settings-form" role="status">
    <div className="settings-actions"><Badge tone={report.ok ? "success" : "danger"}>{report.ok ? "문제가 없습니다." : "문제가 발견되었습니다."}</Badge><span>{fullDateTime(report.checkedAt, timeZone)}</span></div>
    {!report.ok && <ul className="settings-problems">
      {report.sqlite.filter((message) => message.toLowerCase() !== "ok").map((message, index) => <li key={`sqlite-${index}`}>{message}</li>)}
      {report.foreignKeys > 0 && <li>참조 무결성 오류: {num(report.foreignKeys)}건</li>}
      {report.invariants.map((message, index) => <li key={`invariant-${index}`}>{message}</li>)}
    </ul>}
  </div>;
}