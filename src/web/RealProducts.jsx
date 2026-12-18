import { useEffect, useId, useRef, useState } from "react";
import {
  catalogDraft, catalogPayload, changeProductDraft, gainCents, productCategoryOptions, productFields, receiptDateText,
  receiptQuantityText, roundUpToHundredPesos, scaledText, suggestedRealPrice,
} from "./catalogModel.js";
import { formatMoney } from "./checkoutModel.js";
import { parseCostMicros, parseMoneyCents } from "./numberInput.js";
import { focusNextFieldOnEnter } from "./formNavigation.js";
import { ShelfLabelDialog } from "./ShelfLabelDialog.jsx";
import { getRealProductDetails, getRealProducts, saveRealProduct } from "./supabase.js";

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

// The internal code is not shown: a new product takes its own id as code, which is unique.
const newProductDraft = (fields) => productDraft({ active: false, ...fields, code: fields.id });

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

function ProductEditor({ client, product, initialBarcode, initialFields, categories, suppliers = [], onClose, onSaved }) {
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
  // Last sale price the operator typed (or the saved one): restored while cost or gain is incomplete.
  const typedPrice = useRef(draft.price_cents);
  const pricing = roundedPrice(draft.price_cents);
  const price = pricing?.rounded;
  const changingPrice = baseline && pricing?.cents > 0 && pricing.cents !== baseline.price_cents;
  // The shelf label prints the saved sheet: any unsaved name, unit or price change must be saved first.
  const variable = draft.unit_type === "variable";
  const labelOutdated = baseline && (changingPrice || draft.name.trim() !== baseline.name || draft.unit_type !== baseline.unit_type);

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

  function fields(keys) {
    return productFields.filter(([key]) => keys.includes(key)).map(([key, label, attributes]) => (
      <label key={key}>{label}
        {key === "category"
          ? <select value={draft.category} onChange={(event) => change(key, event.target.value)}>
            {[...new Set([...categories, draft.category])].map((category) => <option key={category}>{category}</option>)}
          </select>
          : <input {...attributes} autoFocus={key === "name"} value={draft[key]}
            onChange={(event) => change(key, event.target.value)} />}
      </label>
    ));
  }

  return (
    <section className="web-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{baseline ? `Editar ${baseline.name}` : "Nuevo producto"}</h2>
      <form className="web-manage-form" onSubmit={submit} onKeyDown={focusNextFieldOnEnter}>
        <fieldset className="web-manage-fields product-fields" disabled={busy || stale}>
          <legend>Principal</legend>
          {fields(["name"])}
          <label>Unidad de venta
            <select value={draft.unit_type} onChange={(event) => change("unit_type", event.target.value)}>
              {Object.entries(unitNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
          <label className="web-check product-active"><input type="checkbox" checked={draft.active}
            onChange={(event) => change("active", event.target.checked)} />Activo en Caja</label>
          {!variable && <>
          <label>Último costo de compra
            <input inputMode="decimal" value={draft.last_purchase_cost_micros}
              onChange={(event) => change("last_purchase_cost_micros", event.target.value)} />
          </label>
          {fields(["gain_basis_points"])}
          <label>Proveedor habitual
            <input list={suppliersId} maxLength={150} value={draft.usual_supplier} autoComplete="off"
              placeholder="Elegí o escribí un proveedor" onChange={(event) => change("usual_supplier", event.target.value)} />
            <datalist id={suppliersId}>{suppliers.map((name) => <option key={name} value={name} />)}</datalist>
          </label>
          {baseline && <div className="web-amount-preview">
            <span>Último proveedor que lo entregó</span>
            <output>{receipts == null ? (linkError ? "No se pudo consultar" : "Consultando…")
              : receipts.length ? receipts[0].supplier : "Sin recepciones"}</output>
            {receipts?.length > 0 && <small>{receiptDateText(receipts[0].received_on)}</small>}
          </div>}
          {fields(["price_cents"])}
          <div className="web-amount-preview product-price-preview">
            <span>Precio final en Caja</span>
            <output>{price == null ? "—" : formatMoney(price)}</output>
            {changingPrice && !linkedUnits && <small>{linkError
              ? "No se pudo consultar si el precio actualiza otros artículos."
              : "Consultando artículos vinculados…"}</small>}
            {changingPrice && linkedUnits?.map(({ name, units_per_pack: quantity }) => {
              const units = BigInt(quantity);
              const unitPrice = ((price / 10000n + units - 1n) / units) * 10000n;
              return <p key={name}>{name} quedará a <strong>{formatMoney(unitPrice)}</strong>.</p>;
            })}
          </div>
          <div className="web-amount-preview">
            <span>Ganancia en pesos</span>
            <output>{gain == null ? "—" : formatMoney(gain)}</output>
          </div>
          {baseline && <div className="web-amount-preview">
            <span>Costo promedio</span>
            <output>{baseline?.average_cost_micros > 0 ? formatCostMicros(baseline.average_cost_micros) : "Sin compras registradas"}</output>
          </div>}
          </>}
        </fieldset>
        <div className="product-sections">
          <fieldset className="web-manage-fields product-fields" disabled={busy || stale}>
            <legend>Código de barras y rubro</legend>
            {fields(["barcode", "category"])}
          </fieldset>
          {!variable && <fieldset className="web-manage-fields product-fields" disabled={busy || stale}>
            <legend>Inventario</legend>
            {draft.unit_type === "kg" && <label>PLU de balanza
              <input inputMode="numeric" maxLength={5} value={draft.scale_plu}
                onChange={(event) => change("scale_plu", event.target.value)} />
            </label>}
            {fields(["stock_min_milli"])}
          </fieldset>}
        </div>
        {receipts?.length > 0 && <section className="product-receipts" aria-labelledby={`${headingId}-receipts`}>
          <h3 id={`${headingId}-receipts`}>Últimas recepciones</h3>
          <ul>
            {receipts.map((receipt, index) => <li key={index}>
              <span>{receiptDateText(receipt.received_on)} · <strong>{receipt.supplier}</strong></span>
              <span>{receiptQuantityText(receipt.quantity_milli, receipt.unit_type)}
                {receipt.effective_cost_micros != null && ` · costo ${formatCostMicros(receipt.effective_cost_micros)}`}</span>
            </li>)}
          </ul>
        </section>}
        {error && <p className="web-error" role="alert">{error}</p>}
        {stale && !conflict && <button type="button" className="web-quiet" disabled={checking}
          onClick={reviewLatest}>{checking ? "Consultando…" : "Revisar versión actual"}</button>}
        {conflict && <section className="web-warning" aria-label="Cambios desde que abriste la ficha">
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
        <div className="web-manage-actions">
          {baseline && !variable && <button type="button" className="web-quiet" disabled={busy || !(baseline.price_cents > 0) || labelOutdated}
            title={labelOutdated ? "Guardá los cambios antes de imprimir la etiqueta." : undefined}
            onClick={() => setLabel(true)}>Imprimir etiqueta</button>}
          <button type="button" className="web-quiet" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="web-primary" disabled={busy || stale}>{busy ? "Guardando…" : "Guardar producto"}</button>
        </div>
      </form>
      {label && <ShelfLabelDialog product={baseline} onClose={() => setLabel(false)} />}
    </section>
  );
}

export function NewRealProduct({ client, initialBarcode, onClose }) {
  const headingId = useId();
  const [categories, setCategories] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [saved, setSaved] = useState(null);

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

  if (saved) return (
    <section className="web-card" aria-labelledby={headingId}>
      <h1 id={headingId}>Producto creado</h1>
      <p className="web-success" role="status">
        <strong>{saved.name}</strong>
        <span>{!saved.active ? "Inactivo en Caja"
          : `Activo en Caja · ${saved.unit_type === "variable" ? unitNames.variable : formatMoney(saved.price_cents)}`}</span>
      </p>
      <div className="web-manage-actions">
        <button type="button" className="web-quiet" onClick={onClose}>Volver</button>
      </div>
    </section>
  );

  return <ProductEditor client={client} initialBarcode={initialBarcode} categories={productCategoryOptions(categories)}
    suppliers={suppliers}
    onClose={onClose} onSaved={setSaved} />;
}

// Product sheet opened from Compras for a product that is not in the catalog yet.
export function ReceiptProductEditor({ client, initialFields, categories, suppliers, onClose, onSaved }) {
  return <ProductEditor client={client} initialFields={initialFields} categories={productCategoryOptions(categories)}
    suppliers={suppliers} onClose={onClose} onSaved={onSaved} />;
}

export function RealProducts({ client, visible, onCreate }) {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const page = await getRealProducts(client, query.trim(), offset, controller.signal);
        if (!controller.signal.aborted) setResult(page);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.code === "42501" ? "Tu cuenta no tiene acceso a Productos."
          : "No se pudo cargar el catálogo real.");
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, visible, query, offset, refresh]);

  function loadPage(nextOffset) {
    setResult(null);
    setError("");
    if (nextOffset === offset) setRefresh((previous) => previous + 1);
    else setOffset(nextOffset);
  }

  return (
    <>
      <div className="web-page-heading"><h1>Productos</h1>
        <button type="button" className="web-primary" onClick={onCreate}>Nuevo producto</button>
      </div>
      <div className="web-manage product-layout" data-editing={Boolean(editor)}>
        <section className="web-card product-catalog" aria-label="Catálogo real">
          <div className="web-card-heading">
            <label>Buscar productos<input type="search" value={query} maxLength={150} disabled={!!editor}
              placeholder="Nombre, código de barras o proveedor"
              onChange={(event) => {
                setQuery(event.target.value);
                setResult(null);
                setOffset(0);
                setError("");
              }} /></label>
            <button type="button" className="web-quiet" disabled={!!editor} onClick={() => loadPage(offset)}>Actualizar</button>
          </div>
          {notice && <p className="web-success" role="status">{notice}</p>}
          {error ? <p className="web-error" role="alert">{error}</p>
            : !result ? <p className="web-muted" role="status">Cargando…</p>
            : !result.products.length ? <p className="web-muted">Sin resultados.</p>
            : <ul className="web-products">
              {result.products.map((product) => (
                <li key={product.id}>
                  <button type="button" disabled={!!editor} aria-current={editor?.id === product.id ? "true" : undefined} onClick={() => {
                    setNotice("");
                    setEditor(product);
                  }}>
                    <span><strong>{product.name}</strong>
                      <small>{product.active ? "Activo" : "Inactivo"}{product.usual_supplier && ` · ${product.usual_supplier}`}</small></span>
                    <span className="web-product-price">
                      <strong>{product.unit_type === "variable" ? unitNames.variable
                        : product.price_cents > 0 ? formatMoney(product.price_cents) : "Sin precio"}</strong>
                    </span>
                  </button>
                </li>
              ))}
            </ul>}
          {result && (offset > 0 || result.has_more) && <div className="web-manage-actions">
            <button type="button" className="web-quiet" disabled={!offset || !!editor} onClick={() => loadPage(offset - pageSize)}>Anterior</button>
            <button type="button" className="web-quiet" disabled={!result.has_more || !!editor} onClick={() => loadPage(offset + pageSize)}>Siguiente</button>
          </div>}
        </section>
        {editor && <ProductEditor key={editor.id} client={client} product={editor}
          categories={productCategoryOptions([editor, ...(result?.categories ?? []).map((category) => ({ category }))])}
          suppliers={result?.suppliers ?? []}
          onClose={() => setEditor(null)}
          onSaved={(saved) => {
            setEditor(null);
            setNotice(`${saved.name} guardado.`);
            loadPage(offset);
          }} />}
      </div>
    </>
  );
}
