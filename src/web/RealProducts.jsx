import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { MagnifyingGlass } from "@phosphor-icons/react";
import {
  catalogDraft, catalogPayload, changeProductDraft, gainCents, productCategoryOptions, productFields, receiptDateText,
  receiptQuantityText, roundUpToHundredPesos, scaledText, suggestedRealPrice, unclassifiedCategory,
  unusualChange,
} from "./catalogModel.js";
import { formatMoney } from "./checkoutModel.js";
import { parseCostMicros, parseMoneyCents } from "./numberInput.js";
import { focusNextFieldOnEnter } from "./formNavigation.js";
import { ShelfLabelDialog } from "./ShelfLabelDialog.jsx";
import { getRealProductDetails, getRealProducts, saveRealProduct } from "./supabase.js";
import "./products.css";

const pageSize = 50;

function productDraft(product = { active: false }) {
  const { controls_stock, ...fields } = catalogDraft("products", product);
  return {
    ...fields, last_purchase_cost_micros: scaledText(product.last_purchase_cost_micros, 1000000),
    usual_supplier: product.usual_supplier ?? "",
  };
}

// Costs are stored in millionths of a peso; show them as money, rounded half-up to cents.
const formatCostMicros = (micros) => formatMoney((BigInt(micros) + 5000n) / 10000n);

function roundedPrice(value) {
  try {
    const cents = parseMoneyCents(value);
    return cents == null ? null : { cents, rounded: BigInt(roundUpToHundredPesos(cents)) };
  } catch {
    return null;
  }
}

// A new product is active by default. Its internal code is assigned by the database (next
// free number); the sheet sends the product's own id as a placeholder.
const newProductDraft = (fields) => productDraft({ active: true, ...fields, code: fields.id });

// What a product sheet sends to pos_save_real_product, with the same checks for every form.
function productForm(draft) {
  const form = catalogPayload("products", draft);
  if (!form.name.trim()) throw new Error("Ingresá el nombre del producto.");
  // Importe variable: the amount is typed in Caja, so it has no price, cost or stock.
  if (form.unit_type === "variable") return {
    ...form, price_cents: 0, last_purchase_cost_micros: null, gain_basis_points: null, stock_min_milli: null,
  };
  // Save exactly the "Precio final en Caja" shown, not the unrounded figure typed.
  form.price_cents = roundUpToHundredPesos(form.price_cents ?? 0);
  form.last_purchase_cost_micros = parseCostMicros(draft.last_purchase_cost_micros, "el último costo de compra");
  // The average cost comes only from receipts; the database keeps the current one.
  delete form.average_cost_micros;
  if (form.active && form.price_cents <= 0) throw new Error("Ingresá un precio mayor que cero para activar el producto.");
  if (form.unit_type === "unit" && form.stock_min_milli % 1000 !== 0) {
    throw new Error("Ingresá el stock mínimo en unidades enteras.");
  }
  return form;
}

function saveErrorMessage(code, editing) {
  const messages = {
    P1003: editing ? "El producto cambió mientras lo editabas. Revisá la versión actual para continuar."
      : "No se pudo confirmar el alta. Buscá el producto por su nombre antes de volver a crearlo.",
    P1004: "La unidad de venta está asociada a existencias o a un pack.",
    P1006: "Otro producto ya tiene ese PLU de balanza.",
    P1009: "Otro producto ya usa ese código de barras.",
    23505: "El código de barras o el PLU ya está en uso.",
    22023: "Revisá los campos y el precio antes de guardar.",
  };
  return messages[code] ?? "No se pudo guardar el producto. Actualizá antes de reintentar.";
}

const unitNames = { unit: "Por unidad", kg: "Por kilo", variable: "Importe variable" };

const fieldLabels = Object.fromEntries([
  ...productFields,
  ["active", "Activo en Caja"],
  ["unit_type", "Unidad de venta"],
  ["scale_plu", "PLU de balanza"],
  ["last_purchase_cost_micros", "Último costo de compra"],
  ["usual_supplier", "Proveedor habitual"],
]);

function displayedValue(key, value) {
  if (key === "unit_type") return unitNames[value] ?? unitNames.unit;
  if (key === "active") return value ? "Sí" : "No";
  return value || "Sin valor";
}

const reveal = (element) => element?.scrollIntoView({ block: "nearest" });

function ProductEditor({ client, product, initialBarcode, initialFields, categories, suppliers = [], blocked, onDirtyChange, onScan, onClose, onSaved }) {
  const headingId = useId();
  const suppliersId = useId();
  const [receipts, setReceipts] = useState(product ? null : []);
  const [newId] = useState(() => product ? null : crypto.randomUUID());
  const productId = product?.id;
  const [baseline, setBaseline] = useState(product);
  const [draft, setDraft] = useState(() => product ? productDraft(product) : newProductDraft({ id: newId, barcode: initialBarcode, ...initialFields }));
  const [label, setLabel] = useState(false);
  const [linkedUnits, setLinkedUnits] = useState(null);
  const [linkError, setLinkError] = useState(false);
  const [conflict, setConflict] = useState(null);
  const [stale, setStale] = useState(false);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);
  const nameField = useRef(null);
  const priceField = useRef(null);
  const beforePrice = useRef(draft);
  const activeField = useRef(null);
  const saveButton = useRef(null);
  // Last sale price the operator typed (or the saved one): restored while cost or gain is incomplete.
  const typedPrice = useRef(draft.price_cents);
  const pricing = roundedPrice(draft.price_cents);
  const price = pricing?.rounded;
  const changingPrice = baseline && pricing?.cents > 0 && pricing.cents !== baseline.price_cents;
  const priceAlert = changingPrice ? unusualChange(baseline.price_cents, pricing.cents) : null;
  // The shelf label prints the saved sheet: any unsaved name, unit or price change must be saved first.
  const variable = draft.unit_type === "variable";
  const unsaved = busy || (baseline && Object.entries(productDraft(baseline)).some(([key, value]) => draft[key] !== value));
  const labelOutdated = baseline && (changingPrice || draft.name.trim() !== baseline.name || draft.unit_type !== baseline.unit_type);

  // The price is what changes most: a saved product opens with it selected, ready to be typed over.
  useEffect(() => {
    if (productId && priceField.current) {
      priceField.current.focus();
      priceField.current.select();
    } else nameField.current.focus();
  }, [productId]);

  useEffect(() => { onDirtyChange?.(Boolean(unsaved)); }, [onDirtyChange, unsaved]);

  useEffect(() => {
    if (!productId) return;
    const controller = new AbortController();
    getRealProductDetails(client, productId, controller.signal).then(
      (details) => {
        if (!controller.signal.aborted) {
          if (details) {
            setLinkedUnits(details.linked_units);
            setReceipts(details.receipts ?? []);
          } else setLinkError(true);
        }
      },
      () => { if (!controller.signal.aborted) setLinkError(true); },
    );
    return () => controller.abort();
  }, [client, productId]);

  async function reviewLatest() {
    setChecking(true);
    try {
      const latest = await getRealProductDetails(client, product.id);
      if (!latest) throw new Error("El producto ya no está disponible. Tus cambios siguen en la ficha.");
      setConflict(latest);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "No se pudo consultar la última versión. Volvé a intentar.");
    } finally {
      setChecking(false);
    }
  }

  const previous = conflict ? productDraft(baseline) : null;
  const current = conflict ? productDraft(conflict) : null;
  const updatedFields = conflict ? Object.keys(current).filter((key) => previous[key] !== current[key]) : [];

  function rebaseDraft(keepMine) {
    const merged = { ...current };
    for (const key of Object.keys(current)) {
      if (draft[key] !== previous[key] && (keepMine || previous[key] === current[key])) merged[key] = draft[key];
    }
    // Price follows cost and gain: if either was edited, recalculate it on the merged values.
    if (["gain_basis_points", "last_purchase_cost_micros"].some((key) => draft[key] !== previous[key])) {
      const suggested = suggestedRealPrice(merged.last_purchase_cost_micros, merged.gain_basis_points);
      if (suggested != null) merged.price_cents = scaledText(suggested, 100);
    }
    typedPrice.current = merged.price_cents;
    setDraft(merged);
    setBaseline(conflict);
    setLinkedUnits(conflict.linked_units);
    setReceipts(conflict.receipts ?? []);
    setConflict(null);
    setStale(false);
  }

  const gain = gainCents(price, draft.last_purchase_cost_micros);
  function change(field, value) {
    if (field === "price_cents") typedPrice.current = value;
    const kept = typedPrice.current;
    setDraft((previous) => changeProductDraft(previous, field, value, kept));
    setError("");
  }

  async function submit(event) {
    event.preventDefault();
    if (saving.current || stale) return;
    let form;
    try {
      form = productForm(draft);
    } catch (failure) {
      setError(failure.message);
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const { data, error: failure } = await saveRealProduct(client, baseline ?? { id: newId, revision: null }, form);
      if (failure) throw failure;
      onSaved(data);
    } catch (failure) {
      setError(saveErrorMessage(failure.code, Boolean(baseline)));
      if (baseline && failure.code === "P1003") setStale(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  // In a saved product, Enter goes from the price to the save button (through "Activo en Caja" when it is off).
  function advance(event) {
    // The price has the focus: a scanned barcode lands here and is not a price. Undo it and look for that product.
    if (onScan && event.key === "Enter" && event.target === priceField.current && /^[0-9]{8,14}$/.test(draft.price_cents.trim())) {
      event.preventDefault();
      typedPrice.current = beforePrice.current.price_cents;
      setDraft(beforePrice.current);
      onScan(draft.price_cents.trim());
    } else if (baseline && event.key === "Enter" && [priceField.current, activeField.current].includes(event.target)) {
      event.preventDefault();
      (event.target === priceField.current && !draft.active ? activeField : saveButton).current.focus();
    } else focusNextFieldOnEnter(event);
  }

  function fields(keys) {
    return productFields.filter(([key]) => keys.includes(key)).map(([key, label, attributes]) => (
      <label key={key}>{label}
        {key === "category"
          ? <select value={draft.category} onChange={(event) => change(key, event.target.value)}>
            {[...new Set([...categories, draft.category])].map((category) => <option key={category}>{category}</option>)}
          </select>
          : <input {...attributes} ref={{ name: nameField, price_cents: priceField }[key]} value={draft[key]}
              onFocus={key === "price_cents" ? () => { beforePrice.current = draft; } : undefined}
            onChange={(event) => change(key, event.target.value)} />}
      </label>
    ));
  }

  return (
    <section className="products-editor" aria-labelledby={headingId}>
      <form className="products-form" onSubmit={submit} onKeyDown={advance}>
        <div className="products-editor-heading">
          <h2 id={headingId}>{baseline ? "Editar producto" : "Nuevo producto"}</h2>
          <label className="web-check"><input ref={activeField} type="checkbox" checked={draft.active} disabled={busy || stale}
            onChange={(event) => change("active", event.target.checked)} />Activo en Caja</label>
        </div>
        <fieldset className="products-fields" disabled={busy || stale}>
          <div className="products-row products-name-row">
            {fields(["name"])}
            <label>Unidad de venta
              <select value={draft.unit_type} onChange={(event) => change("unit_type", event.target.value)}>
                {Object.entries(unitNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
              </select>
            </label>
          </div>
          {!variable && <div>
            <div className="products-row products-price-row">
              {fields(["price_cents"])}
              <label>Último costo de compra
                <input inputMode="decimal" value={draft.last_purchase_cost_micros}
                  onChange={(event) => change("last_purchase_cost_micros", event.target.value)} />
              </label>
              {fields(["gain_basis_points"])}
            </div>
            <dl className="products-figures">
              {price != null && price !== BigInt(pricing.cents) && <div><dt>Precio final en Caja</dt><dd>{formatMoney(price)}</dd></div>}
              {gain != null && <div><dt>Ganancia en pesos</dt><dd>{formatMoney(gain)}</dd></div>}
              {baseline?.average_cost_micros > 0 && <div><dt>Costo promedio</dt><dd>{formatCostMicros(baseline.average_cost_micros)}</dd></div>}
            </dl>
            {changingPrice && !linkedUnits && <p className="products-linked">{linkError
              ? "No se pudo consultar si el precio actualiza otros artículos."
              : "Consultando artículos vinculados…"}</p>}
            {changingPrice && linkedUnits?.map(({ name, units_per_pack: quantity }) => {
              const units = BigInt(quantity);
              const unitPrice = ((price / 10000n + units - 1n) / units) * 10000n;
              return <p key={name} className="products-linked">{name} quedará a <strong>{formatMoney(unitPrice)}</strong>.</p>;
            })}
          </div>}
          <div className="products-row">{fields(["category", "barcode"])}</div>
          {!variable && <div className="products-row">
            <label>Proveedor habitual
              <input list={suppliersId} maxLength={150} value={draft.usual_supplier} autoComplete="off"
                placeholder="Elegí o escribí un proveedor" onChange={(event) => change("usual_supplier", event.target.value)} />
              <datalist id={suppliersId}>{suppliers.map((name) => <option key={name} value={name} />)}</datalist>
            </label>
            {draft.unit_type === "kg" && <label>PLU de balanza
              <input inputMode="numeric" maxLength={5} value={draft.scale_plu}
                onChange={(event) => change("scale_plu", event.target.value)} />
            </label>}
            {fields(["stock_min_milli"])}
          </div>}
        </fieldset>
        {baseline && !variable && <div className="products-extras">
          {linkError && !receipts && <p className="products-linked">No se pudieron consultar las recepciones.</p>}
          {receipts?.length > 0 && <details className="products-receipts">
            <summary>Última recepción: {receipts[0].supplier}, {receiptDateText(receipts[0].received_on)}</summary>
            <ul>
              {receipts.map((receipt, index) => <li key={index}>
                <span>{receiptDateText(receipt.received_on)} · <strong>{receipt.supplier}</strong></span>
                <span>{receiptQuantityText(receipt.quantity_milli, receipt.unit_type)}
                  {receipt.effective_cost_micros != null && ` · costo ${formatCostMicros(receipt.effective_cost_micros)}`}</span>
              </li>)}
            </ul>
          </details>}
          <button type="button" className="products-link" disabled={busy || !(baseline.price_cents > 0) || labelOutdated}
            title={labelOutdated ? "Guardá los cambios antes de imprimir la etiqueta." : undefined}
            onClick={() => setLabel(true)}>Imprimir etiqueta</button>
        </div>}
        {conflict && <section ref={reveal} className="web-warning" aria-label="Cambios desde que abriste la ficha">
          <strong>Cambios desde que abriste la ficha</strong>
          {updatedFields.length ? <ul>
            {updatedFields.map((key) => <li key={key}>{fieldLabels[key]} · Actual: {displayedValue(key, current[key])}
              {draft[key] !== previous[key] && ` · Tu edición: ${displayedValue(key, draft[key])}`}</li>)}
          </ul> : <p>La ficha cambió de versión. Tus campos editados se pueden conservar.</p>}
          <div className="web-manage-actions">
            <button type="button" className="web-quiet" onClick={() => rebaseDraft(false)}>Usar valores actuales en los conflictos</button>
            <button type="button" className="web-quiet" onClick={() => rebaseDraft(true)}>Conservar mis cambios</button>
          </div>
        </section>}
        <div className="products-actions">
          {error && <p className="products-notice" role="alert">{error}</p>}
          {blocked && unsaved && <p className="products-notice" role="alert">Guardá o cancelá los cambios antes de abrir otro producto.</p>}
          {priceAlert && <p className="products-notice" role="status"><strong>Revisá el precio:</strong> {formatMoney(price)} es {priceAlert} ({formatMoney(baseline.price_cents)}).</p>}
          {stale && !conflict && <button type="button" className="web-quiet" disabled={checking}
            onClick={reviewLatest}>{checking ? "Consultando…" : "Revisar versión actual"}</button>}
          <button type="button" className="web-quiet" onClick={onClose} disabled={busy}>Cancelar</button>
          <button ref={saveButton} className="web-primary" disabled={busy || stale}>{busy ? "Guardando…" : "Guardar producto"}</button>
        </div>
      </form>
      {label && <ShelfLabelDialog product={baseline} onClose={() => setLabel(false)} />}
    </section>
  );
}

export function NewRealProduct({ client, initialBarcode, onClose }) {
  const [categories, setCategories] = useState([]);
  const [suppliers, setSuppliers] = useState([]);

  useEffect(() => {
    const controller = new AbortController();
    getRealProducts(client, "", 0, controller.signal).then(
      (page) => {
        if (controller.signal.aborted) return;
        setCategories((page.categories ?? []).map((category) => ({ category })));
        setSuppliers(page.suppliers ?? []);
      },
      () => {},
    );
    return () => controller.abort();
  }, [client]);

  return <ProductEditor client={client} initialBarcode={initialBarcode} categories={productCategoryOptions(categories)}
    suppliers={suppliers}
    onClose={onClose} onSaved={onClose} />;
}

// Product sheet opened from Compras for a product that is not in the catalog yet.
export function ReceiptProductEditor({ client, initialFields, categories, suppliers, onClose, onSaved }) {
  return <ProductEditor client={client} initialFields={initialFields} categories={productCategoryOptions(categories)}
    suppliers={suppliers} onClose={onClose} onSaved={onSaved} />;
}

// "Sin clasificar" is not shown: only a product that has a category says so.
const productNote = (product) => [
  !product.active && "Inactivo", product.category !== unclassifiedCategory && product.category, product.usual_supplier,
].filter(Boolean).join(" · ");

export function RealProducts({ client, visible, onCreate }) {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [notice, setNotice] = useState("");
  const search = useRef(null);
  // Enter pressed before the results arrived (a barcode reader always does it): open the first one then.
  const openFirst = useRef(false);

  function open(product) {
    if (product.id === editor?.id) return;
    if (editor && dirty) {
      setBlocked(true);
      return;
    }
    setNotice("");
    setBlocked(false);
    setEditor(product);
  }
  const openResult = useEffectEvent(open);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const page = await getRealProducts(client, query.trim(), offset, controller.signal);
        if (controller.signal.aborted) return;
        setResult(page);
        if (openFirst.current && page.products.length) openResult(page.products[0]);
        openFirst.current = false;
      } catch (failure) {
        if (controller.signal.aborted) return;
        openFirst.current = false;
        setError(failure.code === "42501" ? "Tu cuenta no tiene acceso a Productos."
          : "No se pudo cargar el catálogo real.");
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, visible, query, offset, refresh]);

  // Every task starts in the search: on arrival and after closing a sheet, ready to type the next product.
  useEffect(() => {
    if (!visible || editor) return;
    search.current.focus();
    search.current.select();
  }, [visible, editor]);

  function loadPage(nextOffset) {
    setResult(null);
    setError("");
    if (nextOffset === offset) setRefresh((previous) => previous + 1);
    else setOffset(nextOffset);
  }

  return (
    <div className="products-page" data-editing={Boolean(editor)}>
      <div className="products-toolbar">
        <h1>Productos</h1>
        <label className="products-search"><span className="products-hidden-label">Buscar productos</span>
          <MagnifyingGlass size={20} aria-hidden="true" />
          <input ref={search} type="search" value={query} maxLength={150} autoComplete="off"
            placeholder="Nombre, código de barras o proveedor"
            onChange={(event) => {
              openFirst.current = false;
              setQuery(event.target.value);
              setResult(null);
              setOffset(0);
              setError("");
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !query.trim()) return;
              event.preventDefault();
              if (result?.products.length) open(result.products[0]);
              else openFirst.current = !result;
            }} /></label>
        <button type="button" className="products-link" onClick={() => loadPage(offset)}>Actualizar</button>
        <button type="button" className={editor ? "web-quiet" : "web-primary"} onClick={onCreate}>Nuevo producto</button>
      </div>
      <section className="products-catalog" aria-label="Catálogo real">
        {error ? <p className="web-error" role="alert">{error}</p>
          : !result ? <p className="web-muted" role="status">Cargando…</p>
          : !result.products.length ? <p className="web-muted">Sin resultados.</p>
          : <ul>
            {result.products.map((product) => (
              <li key={product.id}>
                <button type="button" className="products-item" data-inactive={product.active ? undefined : "true"}
                  aria-current={editor?.id === product.id ? "true" : undefined} onClick={() => open(product)}>
                  <span>{product.name}</span>
                  <small>{productNote(product)}</small>
                  <span className="products-item-price">{product.unit_type === "variable" ? unitNames.variable
                    : product.price_cents > 0 && `${formatMoney(product.price_cents)}${product.unit_type === "kg" ? " /kg" : ""}`}</span>
                </button>
              </li>
            ))}
          </ul>}
        {result && (offset > 0 || result.has_more) && <div className="web-manage-actions products-pages">
          <button type="button" className="web-quiet" disabled={!offset} onClick={() => loadPage(offset - pageSize)}>Anterior</button>
          <button type="button" className="web-quiet" disabled={!result.has_more} onClick={() => loadPage(offset + pageSize)}>Siguiente</button>
        </div>}
      </section>
      {editor ? <ProductEditor key={editor.id} client={client} product={editor} blocked={blocked} onDirtyChange={setDirty}
        onScan={(code) => { openFirst.current = true; setQuery(code); loadPage(0); }}
        categories={productCategoryOptions([editor, ...(result?.categories ?? []).map((category) => ({ category }))])}
        suppliers={result?.suppliers ?? []}
        onClose={() => setEditor(null)}
        onSaved={(saved) => {
          setEditor(null);
          setNotice(`${saved.name} guardado.`);
          // The list stays in place: the saved row changes at once and the page is read again behind it.
          setResult((page) => page && { ...page, products: page.products.map((product) => product.id === saved.id ? { ...product, ...saved } : product) });
          setRefresh((previous) => previous + 1);
        }} />
        : <p className="products-idle" role="status">{notice || "Elegí un producto para editarlo."}</p>}
    </div>
  );
}
