import { useState } from "react";
import { Banknote, Database, Landmark, Monitor, Settings, ShieldCheck, ShoppingBasket } from "lucide-react";
import { Button, Spinner } from "../../components/ui.tsx";
import { useSeller } from "../store.tsx";
import { AccountSection } from "../settings/AccountSection.tsx";
import { BoothSection, CashboxSection, SalesSection, SecuritySection } from "../settings/BasicSections.tsx";
import { BackupSection } from "../settings/BackupSection.tsx";
import { DisplaySection } from "../settings/DisplaySection.tsx";
import "../settings/settings.css";

const sections = [
	{ id: "general", label: "일반", icon: Settings },
	{ id: "sales", label: "판매", icon: ShoppingBasket },
	{ id: "account", label: "계좌 및 토스 QR", icon: Landmark },
	{ id: "display", label: "구매자 디스플레이", icon: Monitor },
	{ id: "security", label: "보안", icon: ShieldCheck },
	{ id: "backup", label: "데이터 관리", icon: Database },
	{ id: "cashbox", label: "현금 시재", icon: Banknote },
] as const;
type Section = (typeof sections)[number]["id"];

export default function SettingsPage() {
	const { settings } = useSeller();
	const [active, setActive] = useState<Section>("general");
	const [visited, setVisited] = useState<Section[]>(["general"]);
	const [restoreVersion, setRestoreVersion] = useState(0);
	if (!settings) return <Spinner label="설정 불러오는 중" />;

	const content = {
		general: <BoothSection booth={settings.booth} seller={settings.seller} />,
		sales: <SalesSection seller={settings.seller} />,
		account: <AccountSection account={settings.account} bankMap={settings.bankMap} />,
		display: <DisplaySection active={active === "display"} display={settings.display} lanEnabled={settings.security.lanEnabled} timeZone={settings.booth.timeZone} />,
		security: <SecuritySection security={settings.security} />,
		backup: <BackupSection active={active === "backup"} backup={settings.backup} timeZone={settings.booth.timeZone} onRestored={() => setRestoreVersion((version) => version + 1)} />,
		cashbox: <CashboxSection cashbox={settings.cashbox} />,
	};
	return <section className="settings-page" aria-labelledby="settings-title">
		<h1 id="settings-title">설정</h1>
		<div className="settings-layout">
			<nav className="settings-nav" aria-label="설정 메뉴">
				{sections.map(({ id, label, icon: Icon }) => <Button key={id} id={`settings-tab-${id}`} variant="ghost" aria-current={id === active ? "page" : undefined} aria-controls={visited.includes(id) ? `settings-section-${id}` : undefined} onClick={() => {
					setActive(id);
					setVisited((previous) => previous.includes(id) ? previous : [...previous, id]);
				}}><Icon size={17} aria-hidden="true" />{label}</Button>)}
			</nav>
			<div className="settings-content">
				{sections.filter(({ id }) => visited.includes(id)).map(({ id }) => <section key={id === "backup" ? id : `${id}-${restoreVersion}`} className="settings-section" id={`settings-section-${id}`} aria-labelledby={`settings-tab-${id}`} hidden={id !== active}>{content[id]}</section>)}
			</div>
		</div>
	</section>;
}