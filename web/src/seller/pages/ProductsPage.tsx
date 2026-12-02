import { useState } from "react";
import { ArrowDown, ArrowUp, Image, Pencil, Plus, Tags } from "lucide-react";
import type { Category, Product } from "@shared/types.ts";
import { Badge, Button, EmptyState, IconButton, Input, Modal, Spinner, Toggle } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { won } from "../../lib/format.ts";
import { ProductEditor } from "../products/ProductEditor.tsx";
import { orderByPosition, swapIds } from "../products/order.ts";
import { useSeller } from "../store.tsx";
import "../products/products.css";

export default function ProductsPage() {
	const { catalog, reloadCatalog, reportError, toast } = useSeller();
	const [filter, setFilter] = useState<number | "all" | "none">("all");
	const [editing, setEditing] = useState<number | "new" | null>(null);
	const [showCategories, setShowCategories] = useState(false);
	const [busy, setBusy] = useState(false);
	if (!catalog) return <Spinner label="상품 목록 불러오는 중" />;

	const categories = orderByPosition(catalog.categories);
	const products = orderByPosition(catalog.products);
	const visible = products.filter((product) => filter === "all" || product.categoryId === (filter === "none" ? null : filter));
	const selected = products.find((product) => product.id === editing);

	async function mutate(request: () => Promise<unknown>) {
		setBusy(true);
		try {
			await request();
			await reloadCatalog();
			toast("저장했습니다.", "success");
		} catch (error) {
			reportError(error);
		} finally {
			setBusy(false);
		}
	}

	return <section className="products-page" aria-labelledby="products-title">
		<header className="products-head">
			<div><h1 id="products-title">상품 관리</h1><p>상품을 비활성화해도 기존 주문 내역은 유지됩니다.</p></div>
			<div className="products-actions">
				<Button onClick={() => setShowCategories(true)}><Tags size={16} />카테고리 관리</Button>
				<Button variant="primary" onClick={() => setEditing("new")}><Plus size={16} />새 상품</Button>
			</div>
		</header>
		<div className="products-actions products-filters" role="group" aria-label="카테고리 필터">
			{[{ id: "all" as const, name: "전체", active: true }, ...categories, { id: "none" as const, name: "미분류", active: true }].map((category) =>
				<Button size="sm" key={category.id} variant={filter === category.id ? "primary" : "secondary"} aria-pressed={filter === category.id} onClick={() => setFilter(category.id)}>
					{category.name}{!category.active && " (비활성)"}
				</Button>)}
		</div>
		{visible.length === 0 ? <EmptyState title="표시할 상품이 없습니다." /> : <>
			<div className="products-row products-columns" aria-hidden="true"><span>상품</span><span>가격</span><span>카테고리</span><span>판매 단위</span><span>옵션</span><span>상태 및 관리</span></div>
			<ul className="products-list">
				{visible.map((product, index) => {
					const category = categories.find((item) => item.id === product.categoryId);
					const move = (offset: number) => {
						const neighbor = visible[index + offset];
						if (neighbor) void mutate(() => api.post("/api/products/reorder", { ids: swapIds(products, product.id, neighbor.id) }));
					};
					return <li className={`products-row ${product.active ? "" : "products-inactive"}`} key={product.id}>
						<div className="products-identity"><Thumbnail url={product.imageUrl} /><div><small>{product.code}</small><strong>{product.name}</strong></div></div>
						<span>{product.isCustom ? "판매 시 입력" : won(product.price)}</span>
						<span>{category ? `${category.name}${category.active ? "" : " (비활성)"}` : "미분류"}</span>
						<span>{product.unitLabel} · {product.piecesPerUnit}{product.pieceLabel} 구성</span>
						<span>옵션 {product.variants.length}개</span>
						<div className="products-actions">
							<Toggle label={product.active ? "활성" : "비활성"} checked={product.active} disabled={busy} onChange={(active) => void mutate(() => api.patch(`/api/products/${product.id}`, { active }))} />
							<IconButton size="sm" label={`${product.name} 위로 이동`} disabled={busy || index === 0} onClick={() => move(-1)}><ArrowUp size={16} /></IconButton>
							<IconButton size="sm" label={`${product.name} 아래로 이동`} disabled={busy || index === visible.length - 1} onClick={() => move(1)}><ArrowDown size={16} /></IconButton>
							<IconButton size="sm" label={`${product.name} 편집`} disabled={busy} onClick={() => setEditing(product.id)}><Pencil size={16} /></IconButton>
						</div>
					</li>;
				})}
			</ul>
		</>}
		{(editing === "new" || selected) && <ProductEditor key={editing} product={selected} categories={categories} initialCategory={typeof filter === "number" ? filter : null} onCreated={setEditing} onClose={() => setEditing(null)} />}
		{showCategories && <CategoryManager categories={categories} onClose={() => setShowCategories(false)} />}
	</section>;
}

function Thumbnail({ url }: { url: Product["imageUrl"] }) {
	return <span className="products-thumb">{url ? <img src={url} alt="" loading="lazy" /> : <Image size={18} aria-hidden="true" />}</span>;
}

function CategoryManager({ categories, onClose }: { categories: Category[]; onClose: () => void }) {
	const { reloadCatalog, reportError, toast } = useSeller();
	const [draft, setDraft] = useState<{ id: number | null; name: string; active: boolean } | null>(null);
	const [busy, setBusy] = useState(false);
	async function save() {
		if (!draft || busy) return;
		const { id, ...patch } = draft;
		setBusy(true);
		try {
			if (id === null) await api.post("/api/categories", patch);
			else await api.patch(`/api/categories/${id}`, patch);
			await reloadCatalog();
			setDraft(null);
			toast("저장했습니다.", "success");
		} catch (error) { reportError(error); }
		finally { setBusy(false); }
	}
	const original = categories.find((category) => category.id === draft?.id);
	return <Modal open title="카테고리 관리" onClose={onClose} dismissible={!busy}>
		<div className="products-stack">
			<Button disabled={busy} onClick={() => setDraft({ id: null, name: "", active: true })}><Plus size={16} />카테고리 추가</Button>
			{categories.length === 0 && <EmptyState title="등록된 카테고리가 없습니다." />}
			<ul className="products-list">{categories.map((category) => <li key={category.id} className="products-subrow">
				<strong>{category.name}</strong><Badge tone={category.active ? "success" : "neutral"}>{category.active ? "활성" : "비활성"}</Badge>
				<IconButton label={`${category.name} 편집`} disabled={busy} onClick={() => setDraft(category)}><Pencil size={16} /></IconButton>
			</li>)}</ul>
			{draft && <form className="products-stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
				<Input label="카테고리 이름" required maxLength={40} value={draft.name} disabled={busy} onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })} />
				<Toggle label="활성" checked={draft.active} disabled={busy} onChange={(active) => setDraft({ ...draft, active })} />
				<div className="products-actions"><Button disabled={busy} onClick={() => setDraft(null)}>취소</Button><Button type="submit" variant="primary" loading={busy} disabled={!draft.name.trim() || (draft.name === original?.name && draft.active === original.active)}>저장</Button></div>
			</form>}
		</div>
	</Modal>;
}