import { useEffect, useId, useRef, useState } from "react";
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

const searchText = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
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

// What the row says first: "−10 %", "3x2", "2ª al 50 %" or the special price and its quantity.
function offerText(promotion) {
  if (promotion.kind === "quantity_price") {
    return `${formatMoney(promotion.special_price_cents)} desde ${formatQuantity(promotion.min_quantity_milli)} ${quantityUnit(promotion.products)}`;
  }
  const summary = promotionSummary(promotion, formatMoney, formatQuantity);
  return promotion.kind === "percent" ? `−${summary.replace(/ de descuento$/, "")}` : summary;
}

// The name a promotion gets when none is typed; empty while its data is incomplete.
function automaticName(draft) {
  try {
    return promotionPayload({ ...draft, name: "" }, { formatMoney, formatQuantity }).name;
  } catch {
    return "";
  }
}

// The draft of the form. An automatic name is left empty, so it follows the changes.
function editorDraft(promotion) {
  const draft = promotionDraft(promotion);
  return draft.name === automaticName(draft) ? { ...draft, name: "" } : draft;
}

const saveError = (failure) => serverRejected(failure) ? messages[failure.code] ?? "No se pudo guardar la promoción."
  : "No se pudo confirmar el guardado. Volvé a intentar.";

const noResults = { term: "", products: [] };

function TargetPicker({ client, products, categories, chosenCategories, onProduct, onCategory, autoFocus }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState(noResults);
  // Enter pressed before the results arrived (a barcode reader does it): the first one is added when they do.
  const enterTerm = useRef("");
  const listId = useId();
  const term = query.trim();

  function add(option) {
    enterTerm.current = "";
    if (option.product) onProduct(option.product);
    else onCategory(option.category);
    setQuery("");
    setOpen(false);
  }
  // Without a search the list offers every category; with one, the matching categories and then the products.
  const optionsFor = (page) => [
    ...categories.filter((category) => !chosenCategories.includes(category) && searchText(category).startsWith(searchText(term)))
      .map((category) => ({ key: `category:${category}`, category })),
    ...page.products.filter((product) => !products.some((item) => item.id === product.id)).slice(0, 8)
      .map((product) => ({ key: product.id, product })),
  ];

  useEffect(() => {
    if (!term) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getRealProducts(client, term, 0, controller.signal).then((page) => {
        if (controller.signal.aborted) return;
        const found = { term, products: page.products.filter((product) => product.unit_type !== "variable")
          .sort((left, right) => Number(right.active) - Number(left.active)) };
        const [first] = optionsFor(found);
        if (enterTerm.current === term && first) add(first);
        else setResults(found);
      }, () => {});
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, term]);

  const options = open ? optionsFor(results.term === term ? results : noResults) : [];
  return <div className="promotion-picker" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <label>Producto o rubro<input type="search" value={query} maxLength={150} placeholder="Nombre, código o rubro" autoFocus={autoFocus}
      aria-controls={listId} autoComplete="off"
      onClick={() => setOpen(true)} onChange={(event) => { enterTerm.current = ""; setQuery(event.target.value); setOpen(true); }}
      onKeyDown={(event) => {
        if (event.key === "Escape") { setQuery(""); setOpen(false); }
        // With nothing typed, Enter goes on to the next field.
        if (event.key !== "Enter" || !term) return;
        event.preventDefault();
        if (options[0]?.category || results.term === term) { if (options[0]) add(options[0]); }
        else enterTerm.current = term;
      }} /></label>
    {options.length > 0 && <ul id={listId} className="promotion-options">
      {options.map((option) => <li key={option.key}>
        <button type="button" onClick={() => add(option)}>
          {option.product ? <><span>{option.product.name}{!option.product.active && <small>Inactivo</small>}</span>
            <span>{formatMoney(option.product.price_cents)}{option.product.unit_type === "kg" && " / kg"}</span></>
            : <><span>{option.category}</span><small>Rubro</small></>}
        </button>
      </li>)}
    </ul>}
  </div>;
}

function PromotionEditor({ client, promotion, categories, onClose, onLock, onSaved }) {
  const [draft, setDraft] = useState(() => editorDraft(promotion));
  const [id] = useState(() => promotion?.id ?? crypto.randomUUID());
  // Dates, days and name are the exception: they show from the start only when the promotion uses them.
  const [detailed, setDetailed] = useState(() => Boolean(draft.startsOn || draft.endsOn || draft.weekdays.length || draft.name || !draft.active));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const headingId = useId();
  const fields = useRef(null);
  // A new promotion starts at its product; an existing one, at its figures.
  useEffect(() => { if (promotion) fields.current?.querySelector(".promotion-figures input")?.focus(); }, [promotion]);
  const change = (values) => { onLock(); setError(""); setDraft((current) => ({ ...current, ...values })); };
  const include = (key, value) => { change({}); setDraft((current) => ({ ...current, [key]: [...current[key], value] })); };
  const without = (key, value) => change({ [key]: draft[key].filter((item) => item !== value) });
  const unit = quantityUnit(draft.products);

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
    onLock();
    setBusy(true);
    try {
      const { data, error: failure } = await savePromotion(client, { id, revision: promotion?.revision ?? null, form });
      if (failure) throw failure;
      onSaved(data);
    } catch (failure) {
      setError(saveError(failure));
      setBusy(false);
    }
  }

  return (
    <section className="web-card promotion-editor" aria-labelledby={headingId}>
      <h2 id={headingId}>{promotion ? promotion.name : "Nueva promoción"}</h2>
      <form className="web-manage-form promotion-form" onSubmit={submit} onKeyDown={focusNextFieldOnEnter}>
        <fieldset ref={fields} className="promotion-fields" disabled={busy}>
          <div className="promotion-kinds" role="radiogroup" aria-label="Tipo">
            {Object.entries(promotionKinds).map(([kind, label]) => <label key={kind} className="promotion-kind">
              <input type="radio" name="promotion-kind" checked={draft.kind === kind} onChange={() => change({ kind })} />{label}
            </label>)}
          </div>
          {draft.kind === "percent" && <div className="promotion-figures">
            <label>Descuento (%)<input inputMode="decimal" value={draft.percent} onChange={(event) => change({ percent: event.target.value })} /></label>
          </div>}
          {draft.kind === "bundle" && <div className="promotion-figures">
            <div className="promotion-chips" role="group" aria-label="Atajos">
              {bundlePresets.map(([label, size, percent]) => <button key={label} type="button" className="promotion-chip"
                aria-pressed={draft.groupSize === String(size) && draft.groupPercent === percent}
                onClick={() => change({ groupSize: String(size), groupPercent: percent })}>{label}</button>)}
            </div>
            <label>Cada (unidades)<input inputMode="numeric" value={draft.groupSize} onChange={(event) => change({ groupSize: event.target.value })} /></label>
            <label>Descuento en la última (%)<input inputMode="decimal" value={draft.groupPercent}
              onChange={(event) => change({ groupPercent: event.target.value })} /></label>
          </div>}
          {draft.kind === "quantity_price" && <div className="promotion-figures">
            <label>Desde ({unit})<input inputMode="decimal" value={draft.minQuantity} onChange={(event) => change({ minQuantity: event.target.value })} /></label>
            <label>Precio especial ({unit === "kg" ? "por kg" : "por unidad"})<input inputMode="decimal" value={draft.specialPrice}
              onChange={(event) => change({ specialPrice: event.target.value })} /></label>
          </div>}

          <TargetPicker client={client} products={draft.products} categories={categories} chosenCategories={draft.categories}
            autoFocus={!promotion} onProduct={(product) => include("products", product)}
            onCategory={(category) => include("categories", category)} />
          {draft.categories.length + draft.products.length > 0 && <ul className="promotion-chosen" aria-label="Productos y rubros elegidos">
            {draft.categories.map((category) => <li key={category}><span>{category} <small>Rubro</small></span>
              <button type="button" className="web-remove" aria-label={`Quitar rubro ${category}`}
                onClick={() => without("categories", category)}><X size={14} aria-hidden="true" /></button>
            </li>)}
            {draft.products.map((product) => <li key={product.id}><span>{product.name}</span>
              <button type="button" className="web-remove" aria-label={`Quitar ${product.name}`}
                onClick={() => without("products", product)}><X size={14} aria-hidden="true" /></button>
            </li>)}
          </ul>}

          {!detailed ? <button type="button" className="promotion-more" onClick={() => setDetailed("opened")}>Fechas, días y nombre</button> : <>
            <div className="promotion-figures">
              <label>Desde el<input type="date" autoFocus={detailed === "opened"} value={draft.startsOn} onChange={(event) => change({ startsOn: event.target.value })} /></label>
              <label>Hasta el<input type="date" value={draft.endsOn} onChange={(event) => change({ endsOn: event.target.value })} /></label>
            </div>
            <div className="promotion-days" role="group" aria-label="Días">
              <span aria-hidden="true">Días</span>
              {weekdayNames.map((name, index) => <button key={name} type="button" className="promotion-chip"
                aria-pressed={draft.weekdays.includes(index + 1)}
                onClick={() => draft.weekdays.includes(index + 1) ? without("weekdays", index + 1)
                  : include("weekdays", index + 1)}>{name}</button>)}
            </div>
            <div className="promotion-figures">
              <label>Nombre<input value={draft.name} maxLength={60} placeholder={automaticName(draft)}
                onChange={(event) => change({ name: event.target.value })} /></label>
              <label className="web-check">
                <input type="checkbox" checked={draft.active} onChange={(event) => change({ active: event.target.checked })} />Activa
              </label>
            </div>
          </>}
        </fieldset>
        <div className="web-manage-actions">
          {error && <p className="web-error" role="alert">{error}</p>}
          <button type="button" className="web-quiet" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="web-primary" disabled={busy}>{busy ? "Guardando…" : "Guardar promoción"}</button>
        </div>
      </form>
    </section>
  );
}

function PromotionRow({ promotion, current, locked, busy, error, onOpen, onToggle }) {
  const status = promotionStatus(promotion);
  const dates = validity(promotion);
  const { name } = editorDraft(promotion);
  const target = [...promotion.categories, ...promotion.products.map((product) => product.name)].join(", ");
  return <li className="promotion-row" data-off={status === "Pausada" || status === "Vencida"}>
    <button type="button" className="promotion-open" disabled={locked} aria-current={current ? "true" : undefined} onClick={onOpen}>
      <strong>{offerText(promotion)}</strong>
      <span className="promotion-target">{name && <b>{name} · </b>}{target}</span>
      <span className="promotion-when">{status !== "Activa" && <b>{status}</b>}{status !== "Activa" && dates && " · "}{dates || (status === "Activa" && "Siempre")}</span>
      <span className="promotion-sold">{promotion.sold_lines > 0
        && `${promotion.sold_lines} ${promotion.sold_lines === 1 ? "venta" : "ventas"} · −${formatMoney(promotion.discount_cents)}`}</span>
    </button>
    {status !== "Vencida" && <button type="button" className="promotion-toggle" disabled={locked} aria-busy={busy}
      aria-label={`${promotion.active ? "Pausar" : "Activar"} ${promotion.name}`} onClick={onToggle}>{promotion.active ? "Pausar" : "Activar"}</button>}
    {error && <p className="web-error" role="alert">{error}</p>}
  </li>;
}

export function Promotions({ client, visible }) {
  const [list, setList] = useState(null);
  const [categories, setCategories] = useState([]);
  const [error, setError] = useState("");
  const [toggleError, setToggleError] = useState(null);
  const [toggling, setToggling] = useState(null);
  // `locked`: the open form has changes, so another promotion cannot replace it.
  const [editor, setEditor] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const newButton = useRef(null);
  const inFlight = useRef(false);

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

  useEffect(() => { if (visible && !editor) newButton.current?.focus({ preventScroll: true }); }, [visible, editor]);

  const open = (promotion) => { setToggleError(null); setEditor({ promotion, locked: false }); };
  // A changed promotion stays in its place of the list; a new one comes with the list.
  const replace = (saved) => setList((current) => current?.map((item) => item.id === saved.id ? saved : item));

  async function toggleActive(promotion) {
    if (inFlight.current) return;
    inFlight.current = true;
    setToggling(promotion.id);
    setToggleError(null);
    try {
      const { data, error: failure } = await savePromotion(client, { id: promotion.id, revision: promotion.revision,
        form: promotionPayload({ ...promotionDraft(promotion), active: !promotion.active }, { formatMoney, formatQuantity }) });
      if (failure) throw failure;
      replace(data);
      // An unchanged form of the same promotion would keep the previous revision.
      setEditor((current) => current?.promotion?.id === data.id ? null : current);
    } catch (failure) {
      setToggleError({ id: promotion.id, message: saveError(failure) });
      // The change may have been saved, here or on another screen: show the promotion as it is.
      setRefresh((count) => count + 1);
    } finally {
      inFlight.current = false;
      setToggling(null);
    }
  }

  if (!visible) return null;
  return (
    <>
      <div className="web-page-heading"><h1>Promociones</h1>
        <button ref={newButton} type="button" className="web-primary" disabled={!!editor} onClick={() => open(null)}>Nueva promoción</button>
      </div>
      <div className="web-manage product-layout" data-editing={Boolean(editor)}>
        <section className="product-catalog promotion-board" aria-label="Promociones">
          {error ? <p className="web-error" role="alert">{error}</p>
            : !list ? <p className="web-muted" role="status">Cargando…</p>
            : !list.length ? <p className="web-muted">Todavía no hay promociones.</p>
            : <ul className="promotion-list">
              {list.map((promotion) => <PromotionRow key={promotion.id} promotion={promotion} busy={toggling === promotion.id}
                error={toggleError?.id === promotion.id ? toggleError.message : ""}
                current={editor?.promotion?.id === promotion.id} locked={Boolean(editor?.locked)}
                onOpen={() => open(promotion)} onToggle={() => toggleActive(promotion)} />)}
            </ul>}
        </section>
        {editor && <PromotionEditor key={editor.promotion?.id ?? "new"} client={client} promotion={editor.promotion}
          categories={categories} onClose={() => setEditor(null)}
          onLock={() => setEditor((current) => current && !current.locked ? { ...current, locked: true } : current)}
          onSaved={(saved) => {
            if (editor.promotion) replace(saved);
            else setRefresh((count) => count + 1);
            setEditor(null);
          }} />}
      </div>
    </>
  );
}
