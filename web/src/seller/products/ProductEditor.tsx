import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Image, Pencil, Plus, Trash2 } from "lucide-react";
import type { Category, Product, Variant } from "@shared/types.ts";
import { MAX_UNIT_PRICE } from "@shared/money.ts";
import { Badge, Button, EmptyState, IconButton, Input, Modal, MoneyInput, NumberInput, Select, Toggle } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { won } from "../../lib/format.ts";
import { useSeller } from "../store.tsx";
import { orderByPosition, swapIds } from "./order.ts";

function ImageField({ file, url, onPick, onRemove, disabled, label }: { file: File | null; url: string | null; onPick: (file: File) => void; onRemove: () => void; disabled: boolean; label: string }) {
  const [local, setLocal] = useState("");
  useEffect(() => {
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    setLocal(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  const preview = file ? local : url;
  return <div className="products-media">
    <span className="products-thumb">{preview ? <img src={preview} alt={`${label} 미리보기`} /> : <Image size={20} aria-hidden="true" />}</span>
    <Input label={label} type="file" accept="image/*" disabled={disabled} onChange={(event) => {
      const chosen = event.currentTarget.files?.[0];
      if (chosen) onPick(chosen);
      event.currentTarget.value = "";
    }} />
    <IconButton label={`${label} 제거`} onClick={onRemove} disabled={disabled || (!url && !file)}><Trash2 size={17} /></IconButton>
  </div>;
}

function productFields(product?: Product, categoryId: number | null = null) {
  return product ? { code: product.code, name: product.name, price: product.isCustom ? null : product.price, categoryId: product.categoryId, unitLabel: product.unitLabel, piecesPerUnit: product.piecesPerUnit as number | null, pieceLabel: product.pieceLabel, active: product.active }
    : { code: "", name: "", price: 0 as number | null, categoryId, unitLabel: "개", piecesPerUnit: 1 as number | null, pieceLabel: "개", active: true };
}

export function ProductEditor({ product, categories, initialCategory, onCreated, onClose }: { product?: Product; categories: Category[]; initialCategory: number | null; onCreated: (id: number) => void; onClose: () => void }) {
  const { reloadCatalog, reportError, toast } = useSeller();
  const [created, setCreated] = useState<Product>();
  const current = product ?? created;
  const [draft, setDraft] = useState(() => productFields(product, initialCategory));
  const [file, setFile] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [variantBusy, setVariantBusy] = useState(false);
  const disabled = busy || variantBusy;
  const dirty = !current || JSON.stringify(draft) !== JSON.stringify(productFields(current)) || !!file || removeImage;
  const validCode = /^[0-9A-Za-z-]{1,10}$/.test(draft.code.trim());
  const valid = validCode && !!draft.name.trim() && !!draft.unitLabel.trim() && !!draft.pieceLabel.trim()
    && draft.piecesPerUnit !== null && draft.piecesPerUnit >= 1 && draft.piecesPerUnit <= 1000
    && (current?.isCustom || (draft.price !== null && draft.price <= MAX_UNIT_PRICE));
  function change<Key extends keyof typeof draft>(key: Key, value: (typeof draft)[Key]) { setDraft({ ...draft, [key]: value }); }

  async function save() {
    if (!valid || disabled || !dirty) return;
    const { price, ...fields } = draft;
    const patch = current?.isCustom ? fields : { ...fields, price };
    let saved = current;
    setBusy(true);
    try {
      if (!current) {
        saved = await api.post<Product>("/api/products", patch);
        setCreated(saved);
      } else if (JSON.stringify(draft) !== JSON.stringify(productFields(current))) {
        saved = await api.patch<Product>(`/api/products/${current.id}`, patch);
      }
      if (!saved) return;
      setDraft(productFields(saved));
      if (file) await api.upload(`/api/products/${saved.id}/image`, file);
      else if (removeImage) await api.del(`/api/products/${saved.id}/image`);
      setFile(null);
      setRemoveImage(false);
      await reloadCatalog();
      if (!product) onCreated(saved.id);
      toast("저장했습니다.", "success");
    } catch (error) {
      reportError(error);
      if (saved) await reloadCatalog().catch(reportError);
    } finally { setBusy(false); }
  }

  return <Modal open title={current ? "상품 편집" : "새 상품"} className="products-editor" dismissible={!disabled} onClose={onClose}>
    <form className="products-stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="products-fields">
        <Input label="상품 번호" required maxLength={10} value={draft.code} aria-invalid={!!draft.code && !validCode} disabled={disabled} onChange={(event) => change("code", event.currentTarget.value)} />
        <Input label="상품 이름" required maxLength={100} value={draft.name} disabled={disabled} onChange={(event) => change("name", event.currentTarget.value)} />
        {current?.isCustom ? <p>기타 상품의 가격은 판매 시 입력합니다.</p> : <MoneyInput label="가격 (원)" value={draft.price} disabled={disabled} onChange={(value) => change("price", value)} />}
        <Select label="카테고리" value={draft.categoryId ?? ""} disabled={disabled} onChange={(event) => change("categoryId", event.currentTarget.value ? Number(event.currentTarget.value) : null)}>
          <option value="">미분류</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}{category.active ? "" : " (비활성)"}</option>)}
        </Select>
        <Input label="판매 단위" placeholder="개, 장, 세트" required maxLength={10} value={draft.unitLabel} disabled={disabled} onChange={(event) => change("unitLabel", event.currentTarget.value)} />
        <NumberInput label="판매 단위당 구성 수량 (1~1,000)" value={draft.piecesPerUnit} disabled={disabled} onChange={(value) => change("piecesPerUnit", value)} />
        <Input label="구성 단위" placeholder="개, 장" required maxLength={10} value={draft.pieceLabel} disabled={disabled} onChange={(event) => change("pieceLabel", event.currentTarget.value)} />
        <Toggle label="판매 활성" checked={draft.active} disabled={disabled} onChange={(value) => change("active", value)} />
      </div>
      {draft.code && !validCode && <p className="products-error" role="status">상품 번호는 영문, 숫자, 하이픈으로 1~10자 입력하세요.</p>}
      <p className="products-hint">예: 데코 스티커 1세트 = 2장. 가격 변경은 기존 주문에 적용되지 않습니다.</p>
      <ImageField label="상품 이미지" file={file} url={removeImage ? null : current?.imageUrl ?? null} disabled={disabled} onPick={(chosen) => { setFile(chosen); setRemoveImage(false); }} onRemove={() => { if (file) setFile(null); else setRemoveImage(true); }} />
      {removeImage && <Button size="sm" disabled={disabled} onClick={() => setRemoveImage(false)}>이미지 제거 취소</Button>}
      <div className="products-actions"><Button type="submit" variant="primary" loading={busy} disabled={!dirty || !valid || variantBusy}>상품 저장</Button></div>
    </form>
    {product && !product.isCustom && <Variants product={product} locked={busy} onBusy={setVariantBusy} />}
    {!current && <p className="products-hint">상품을 등록한 뒤 옵션을 추가할 수 있습니다.</p>}
  </Modal>;
}

function Variants({ product, locked, onBusy }: { product: Product; locked: boolean; onBusy: (busy: boolean) => void }) {
  const { reloadCatalog, reportError, toast } = useSeller();
  const [draft, setDraft] = useState<{ id: number | null; name: string; price: number | null; active: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const variants = orderByPosition(product.variants);
  const original = variants.find((variant) => variant.id === draft?.id);
  const disabled = locked || busy;
  const dirty = !!draft && (!original || draft.name !== original.name || draft.price !== original.price || draft.active !== original.active || !!file || removeImage);

  function edit(variant?: Variant) {
    setFile(null);
    setRemoveImage(false);
    setDraft(variant ? { id: variant.id, name: variant.name, price: variant.price, active: variant.active } : { id: null, name: "", price: null, active: true });
  }

  async function mutate(request: () => Promise<unknown>) {
    setBusy(true);
    onBusy(true);
    try {
      await request();
      await reloadCatalog();
      toast("저장했습니다.", "success");
    } catch (error) { reportError(error); await reloadCatalog().catch(reportError); }
    finally { setBusy(false); onBusy(false); }
  }

  return <section className="products-stack products-variants" aria-label="상품 옵션">
    <header className="products-head"><h3>상품 옵션</h3><Button size="sm" disabled={disabled} onClick={() => edit()}><Plus size={16} />옵션 추가</Button></header>
    {variants.length === 0 ? <EmptyState title="등록된 옵션이 없습니다." /> : <ul className="products-list">{variants.map((variant, index) => <li key={variant.id} className={`products-subrow ${variant.active ? "" : "products-inactive"}`}>
      <div className="products-identity"><span className="products-thumb">{variant.imageUrl ? <img src={variant.imageUrl} alt="" /> : <Image size={16} aria-hidden="true" />}</span><div><strong>{variant.name}</strong><small>{variant.price === null ? "상품 가격 사용" : won(variant.price)}</small></div></div>
      <Badge tone={variant.active ? "success" : "neutral"}>{variant.active ? "활성" : "비활성"}</Badge>
      <div className="products-actions">{[-1, 1].map((offset) => <IconButton size="sm" key={offset} label={`${variant.name} ${offset < 0 ? "위로" : "아래로"} 이동`} disabled={disabled || !variants[index + offset]} onClick={() => void mutate(() => api.post(`/api/products/${product.id}/variants/reorder`, { ids: swapIds(variants, variant.id, variants[index + offset].id) }))}>{offset < 0 ? <ArrowUp size={16} /> : <ArrowDown size={16} />}</IconButton>)}
      <IconButton size="sm" label={`${variant.name} 편집`} disabled={disabled} onClick={() => edit(variant)}><Pencil size={16} /></IconButton></div>
    </li>)}</ul>}
    {draft && <form className="products-stack" onSubmit={(event) => {
      event.preventDefault();
      if (!dirty || disabled || !draft.name.trim() || (draft.price !== null && draft.price > MAX_UNIT_PRICE)) return;
      const { id, ...patch } = draft;
      void mutate(async () => {
        let savedId = id;
        if (id === null) {
          const saved = await api.post<Product>(`/api/products/${product.id}/variants`, patch);
          const newest = orderByPosition(saved.variants).at(-1);
          if (!newest) throw new Error("저장한 옵션을 찾을 수 없습니다.");
          savedId = newest.id;
          setDraft({ id: savedId, ...patch });
        } else if (patch.name !== original?.name || patch.price !== original.price || patch.active !== original.active) await api.patch(`/api/variants/${id}`, patch);
        if (file) await api.upload(`/api/variants/${savedId}/image`, file);
        else if (removeImage) await api.del(`/api/variants/${savedId}/image`);
        setDraft(null);
        setFile(null);
        setRemoveImage(false);
      });
    }}>
      <div className="products-fields">
        <Input label="옵션 이름" required maxLength={60} value={draft.name} disabled={disabled} onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })} />
        <MoneyInput label="옵션 가격 (원)" placeholder="상품 가격 사용" value={draft.price} disabled={disabled} onChange={(price) => setDraft({ ...draft, price })} />
      </div>
      <Toggle label="옵션 활성" checked={draft.active} disabled={disabled} onChange={(active) => setDraft({ ...draft, active })} />
      <ImageField label="옵션 이미지" file={file} url={removeImage ? null : original?.imageUrl ?? null} disabled={disabled} onPick={(chosen) => { setFile(chosen); setRemoveImage(false); }} onRemove={() => { if (file) setFile(null); else setRemoveImage(true); }} />
      {removeImage && <Button size="sm" disabled={disabled} onClick={() => setRemoveImage(false)}>이미지 제거 취소</Button>}
      <div className="products-actions"><Button disabled={disabled} onClick={() => setDraft(null)}>취소</Button><Button type="submit" variant="primary" loading={busy} disabled={!dirty || locked || !draft.name.trim() || (draft.price !== null && draft.price > MAX_UNIT_PRICE)}>옵션 저장</Button></div>
    </form>}
  </section>;
}