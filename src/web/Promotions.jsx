import { useEffect, useId, useState } from "react";
import { X } from "@phosphor-icons/react";
import { productCategoryOptions } from "./catalogModel.js";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { focusNextFieldOnEnter } from "./formNavigation.js";
import {
  bundlePresets, promotionDraft, promotionKinds, promotionPayload, promotionStatus, promotionSummary, weekdayNames,
} from "./promotionModel.js";
import { getPromotions, getRealProducts, savePromotion } from "./supabase.js";
import { serverRejected } from "./usePendingOperation.js";
import "./promotions.css";

const messages = {
  42501: "Hace falta permiso de gestión para cambiar promociones.",
  22023: "Revisá los datos de la promoción.",
  23505: "Esa promoción ya se guardó con otros datos. Volvé a abrirla.",
  P1701: "La promoción cambió en otra pantalla. Volvé a abrirla.",
};

const shortDate = (day) => day.split("-").reverse().slice(0, 2).join("/");

function validity(promotion) {
  const parts = [];
  if (promotion.starts_on && promotion.ends_on) parts.push(`${shortDate(promotion.starts_on)} al ${shortDate(promotion.ends_on)}`);
  else if (promotion.starts_on) parts.push(`Desde ${shortDate(promotion.starts_on)}`);
  else if (promotion.ends_on) parts.push(`Hasta ${shortDate(promotion.ends_on)}`);
  if (promotion.weekdays?.length) parts.push(promotion.weekdays.map((day) => weekdayNames[day - 1]).join(", "));
  return parts.join(" · ");
}

// Quantities are in kg only when every chosen product is sold by weight.
const quantityUnit = (products) => products.length && products.every((product) => product.unit_type === "kg") ? "kg" : "u.";

// The big figure of the shelf sign: "−10 %", "3x2", "2ª al 50 %" or the special price.
function offerFigure(promotion, products) {
  if (promotion.kind === "quantity_price") {
    return { figure: formatMoney(promotion.special_price_cents), note: `desde ${formatQuantity(promotion.min_quantity_milli)} ${quantityUnit(products)}` };
  }
  const summary = promotionSummary(promotion, formatMoney, formatQuantity);
  return { figure: promotion.kind === "percent" ? `−${summary.replace(/ de descuento$/, "")}` : summary, note: "" };
}

const kindGlyphs = { percent: "−%", bundle: "3x2", quantity_price: "$" };
const statusClass = { Activa: "is-on", Programada: "is-soon", Pausada: "is-off", Vencida: "is-off" };

function ProductPicker({ client, chosen, onAdd }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const listId = useId();

  useEffect(() => {
    if (!query.trim()) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getRealProducts(client, query.trim(), 0, controller.signal).then((page) => {
        if (!controller.signal.aborted) setResults(page.products.filter((product) => product.unit_type !== "variable"));
      }, () => {});
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, query]);

  const visible = query.trim() ? results.filter((product) => !chosen.some((item) => item.id === product.id)).slice(0, 8) : [];
  return <div className="promotion-picker">
    <label>Productos<input type="search" value={query} maxLength={150} placeholder="Buscar por nombre o código"
      aria-controls={listId} onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.preventDefault();
        if (event.key === "Enter" && visible[0]) { onAdd(visible[0]); setQuery(""); }
        if (event.key === "Escape") setQuery("");
      }} /></label>
    {visible.length > 0 && <ul id={listId} className="web-products web-search-results">
      {visible.map((product) => <li key={product.id}>
        <button type="button" onClick={() => { onAdd(product); setQuery(""); }}>
          <span><strong>{product.name}</strong><small>{product.category}</small></span>
          <span className="web-product-price">{formatMoney(product.price_cents)}{product.unit_type === "kg" && <small>por kg</small>}</span>
        </button>
      </li>)}
    </ul>}
  </div>;
}

function PromotionEditor({ client, promotion, categories, onClose, onSaved }) {
  const [draft, setDraft] = useState(() => promotionDraft(promotion));
  const [id] = useState(() => promotion?.id ?? crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const headingId = useId();
  const change = (values) => { setError(""); setDraft((current) => ({ ...current, ...values })); };
  const toggle = (key, value) => change({ [key]: draft[key].includes(value) ? draft[key].filter((item) => item !== value) : [...draft[key], value] });
  let automaticName = "";
  try {
    automaticName = promotionPayload({ ...draft, name: "" }, { formatMoney, formatQuantity }).name;
  } catch {
    // The name is suggested once the promotion is complete.
  }
  const unit = quantityUnit(draft.products);
  let preview = null;
  try {
    // The sign shows the offer as soon as its figures are valid, before choosing what it applies to.
    preview = offerFigure(promotionPayload({ ...draft, name: "", categories: ["·"] }, { formatMoney, formatQuantity }), draft.products);
  } catch {
    // Incomplete figures: the sign shows only the kind.
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    let form;
    try {
      form = promotionPayload(draft, { formatMoney, formatQuantity });
    } catch (failure) {
      setError(failure.message);
      return;
    }
    setBusy(true);
    try {
      const { data, error: failure } = await savePromotion(client, { id, revision: promotion?.revision ?? null, form });
      if (failure) throw failure;
      onSaved(data);
    } catch (failure) {
      setError(serverRejected(failure) ? messages[failure.code] ?? "No se pudo guardar la promoción."
        : "No se pudo confirmar el guardado. Volvé a intentar.");
      setBusy(false);
    }
  }

  return (
    <section className="web-card promotion-editor" aria-labelledby={headingId}>
      <header className="promotion-editor-sign">
        <h2 id={headingId}>{promotion ? promotion.name : "Nueva promoción"}</h2>
        <p aria-hidden="true"><strong>{preview?.figure ?? kindGlyphs[draft.kind]}</strong>{preview?.note && <small>{preview.note}</small>}</p>
      </header>
      <form className="web-manage-form promotion-form" onSubmit={submit} onKeyDown={focusNextFieldOnEnter}>
        <fieldset className="promotion-fields" disabled={busy}>
          <div className="promotion-kinds" role="radiogroup" aria-label="Tipo">
            {Object.entries(promotionKinds).map(([kind, label]) => <label key={kind} className="promotion-kind">
              <input type="radio" name="promotion-kind" checked={draft.kind === kind} onChange={() => change({ kind })} />
              <b aria-hidden="true">{kindGlyphs[kind]}</b>{label}
            </label>)}
          </div>
          {draft.kind === "percent" && <div className="promotion-figures">
            <label>Descuento (%)<input inputMode="decimal" value={draft.percent} onChange={(event) => change({ percent: event.target.value })} /></label>
          </div>}
          {draft.kind === "bundle" && <div className="promotion-figures">
            <label>Cada (unidades)<input inputMode="numeric" value={draft.groupSize} onChange={(event) => change({ groupSize: event.target.value })} /></label>
            <label>Descuento en la última (%)<input inputMode="decimal" value={draft.groupPercent}
              onChange={(event) => change({ groupPercent: event.target.value })} /></label>
            <div className="promotion-presets" role="group" aria-label="Atajos">
              {bundlePresets.map(([label, size, percent]) => <button key={label} type="button" className="promotion-chip"
                aria-pressed={draft.groupSize === String(size) && draft.groupPercent === percent}
                onClick={() => change({ groupSize: String(size), groupPercent: percent })}>{label}</button>)}
            </div>
          </div>}
          {draft.kind === "quantity_price" && <div className="promotion-figures">
            <label>Desde ({unit})<input inputMode="decimal" value={draft.minQuantity} onChange={(event) => change({ minQuantity: event.target.value })} /></label>
            <label>Precio especial ({unit === "kg" ? "por kg" : "por unidad"})<input inputMode="decimal" value={draft.specialPrice}
              onChange={(event) => change({ specialPrice: event.target.value })} /></label>
          </div>}

          <div className="promotion-target">
            <span className="promotion-label">Rubros</span>
            <div className="promotion-chips" role="group" aria-label="Rubros">
              {categories.map((category) => <button key={category} type="button" className="promotion-chip"
                aria-pressed={draft.categories.includes(category)} onClick={() => toggle("categories", category)}>{category}</button>)}
            </div>
            <ProductPicker client={client} chosen={draft.products}
              onAdd={(product) => change({ products: [...draft.products, product] })} />
            {draft.products.length > 0 && <ul className="promotion-chosen" aria-label="Productos elegidos">
              {draft.products.map((product) => <li key={product.id}>{product.name}
                <button type="button" className="web-remove" aria-label={`Quitar ${product.name}`}
                  onClick={() => change({ products: draft.products.filter((item) => item.id !== product.id) })}><X size={14} aria-hidden="true" /></button>
              </li>)}
            </ul>}
          </div>

          <div className="promotion-figures">
            <label>Desde el<input type="date" value={draft.startsOn} onChange={(event) => change({ startsOn: event.target.value })} /></label>
            <label>Hasta el<input type="date" value={draft.endsOn} onChange={(event) => change({ endsOn: event.target.value })} /></label>
          </div>
          <div className="promotion-target">
            <span className="promotion-label">Días</span>
            <div className="promotion-chips" role="group" aria-label="Días">
              {weekdayNames.map((name, index) => <button key={name} type="button" className="promotion-chip"
                aria-pressed={draft.weekdays.includes(index + 1)} onClick={() => toggle("weekdays", index + 1)}>{name}</button>)}
            </div>
          </div>
          <div className="promotion-figures">
            <label>Nombre<input value={draft.name} maxLength={60} placeholder={automaticName}
              onChange={(event) => change({ name: event.target.value })} /></label>
            <label className="web-check promotion-active">
              <input type="checkbox" checked={draft.active} onChange={(event) => change({ active: event.target.checked })} />Activa
            </label>
          </div>
        </fieldset>
        {error && <p className="web-error" role="alert">{error}</p>}
        <div className="web-manage-actions">
          <button type="button" className="web-quiet" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="web-primary promotion-save" disabled={busy}>{busy ? "Guardando…" : "Guardar promoción"}</button>
        </div>
      </form>
    </section>
  );
}

export function Promotions({ client, visible }) {
  const [list, setList] = useState(null);
  const [categories, setCategories] = useState([]);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!visible) return undefined;
    const controller = new AbortController();
    Promise.all([getPromotions(client, controller.signal), getRealProducts(client, "", 0, controller.signal)]).then(([promotions, page]) => {
      if (controller.signal.aborted) return;
      setList(promotions);
      setCategories(productCategoryOptions((page.categories ?? []).map((category) => ({ category }))));
    }, (failure) => {
      if (!controller.signal.aborted) setError(failure?.code === "42501" ? "Tu cuenta no tiene acceso a Promociones."
        : "No se pudieron cargar las promociones.");
    });
    return () => controller.abort();
  }, [client, visible, refresh]);

  if (!visible) return null;
  return (
    <>
      <div className="web-page-heading"><h1>Promociones</h1>
        <button type="button" className="web-primary promotion-new" disabled={!!editor} onClick={() => setEditor({ promotion: null })}>Nueva promoción</button>
      </div>
      <div className="web-manage product-layout" data-editing={Boolean(editor)}>
        <section className="product-catalog promotion-board" aria-label="Promociones">
          {error ? <p className="web-error" role="alert">{error}</p>
            : !list ? <p className="web-muted" role="status">Cargando…</p>
            : !list.length ? <p className="web-muted">Todavía no hay promociones.</p>
            : <ul className="promotion-signs">
              {list.map((promotion) => {
                const status = promotionStatus(promotion);
                const target = [...promotion.categories, ...promotion.products.map((product) => product.name)];
                const { figure, note } = offerFigure(promotion, promotion.products);
                return <li key={promotion.id}>
                  <button type="button" className={`promotion-sign ${statusClass[status]}`} disabled={!!editor}
                    aria-current={editor?.promotion?.id === promotion.id ? "true" : undefined} onClick={() => setEditor({ promotion })}>
                    <span className="promotion-sign-offer"><strong>{figure}</strong>{note && <small>{note}</small>}</span>
                    <span className="promotion-sign-body">
                      <strong className="promotion-sign-name">{promotion.name}</strong>
                      <span className="promotion-sign-target">{target.join(", ")}</span>
                      <span className="promotion-sign-meta">
                        <span className={`promotion-status ${statusClass[status]}`}>{status}</span>
                        <span>{validity(promotion) || "Todos los días"}</span>
                      </span>
                      {promotion.sold_lines > 0 && <small className="promotion-sign-sold">
                        {promotion.sold_lines} {promotion.sold_lines === 1 ? "venta" : "ventas"} · −{formatMoney(promotion.discount_cents)}</small>}
                    </span>
                  </button>
                </li>;
              })}
            </ul>}
        </section>
        {editor && <PromotionEditor key={editor.promotion?.id ?? "new"} client={client} promotion={editor.promotion}
          categories={categories} onClose={() => setEditor(null)}
          onSaved={() => { setEditor(null); setRefresh((count) => count + 1); }} />}
      </div>
    </>
  );
}
