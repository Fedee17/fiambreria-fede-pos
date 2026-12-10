import { useCallback, useEffect, useRef, useState } from "react";
import { formatMoney, formatQuantity, normalizeSearch } from "./checkoutModel.js";
import {
  catalogDraft, catalogPayload, productCategoryOptions, productFields, productPriceFromDraft, supplierFields, unclassifiedCategory,
} from "./catalogModel.js";
import { getTestCatalog, getTestSuppliersWithPurchaseTotals, saveTestRecord } from "./supabase.js";
import { RealProducts } from "./RealProducts.jsx";

const operationErrors = {
  "42501": "Tu cuenta no tiene acceso a la gestión.",
  "23505": "Ya existe un registro con ese código, código de barras o CUIT.",
  "22023": "Revisá los campos obligatorios y los datos de prueba.",
  P1003: "El registro cambió. Actualizá la lista y volvé a abrir la ficha.",
  P1004: "Revisá las existencias. Para desactivar su control, ajustá el stock a cero.",
  P1005: "Ingresá un PLU entre 1 y 99999 para un producto por kilo.",
  P1006: "Otro producto ya tiene ese PLU de balanza.",
};

function CatalogEditor({ entity, editor, categoryOptions, onClose, onSaved, client }) {
  const product = entity === "products";
  const { record, id } = editor;
  const [draft, setDraft] = useState(() => catalogDraft(entity, record ?? {}));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const variable = draft.unit_type === "variable";
  const title = product ? (record ? "Editar producto" : "Nuevo producto") : (record ? "Editar proveedor" : "Nuevo proveedor");
  const price = product ? productPriceFromDraft(draft, record) : null;

  const update = (name, value) => {
    setError("");
    setDraft((previous) => ({ ...previous, [name]: value }));
  };

  async function submit(event) {
    event.preventDefault();
    if (inFlight.current) return;
    let form;
    try {
      form = catalogPayload(entity, draft);
    } catch (failure) {
      setError(failure.message);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const { data, error: failure } = await saveTestRecord(client, entity, id, record?.revision ?? null, form);
      if (failure) throw failure;
      onSaved(data);
    } catch (failure) {
      setError(operationErrors[failure.code] ?? "No se pudo guardar. Actualizá la lista antes de reintentar.");
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  return (
    <section className="web-card" aria-labelledby={`edit-${entity}`}>
      <h2 id={`edit-${entity}`}>{title}</h2>
      <form className="web-manage-form" onSubmit={submit}>
        <fieldset className="web-manage-fields" disabled={busy}>
          {(product ? productFields : supplierFields).filter(([name]) =>
            !variable || !["price_cents", "average_cost_micros", "gain_basis_points", "stock_min_milli"].includes(name)).map(([name, label, props]) => (
            <label key={name}>{label}
              {name === "category"
                ? <select value={draft.category || unclassifiedCategory} onChange={(event) => update(name, event.target.value)}>
                  {draft.category && !categoryOptions.includes(draft.category) && <option>{draft.category}</option>}
                  {categoryOptions.map((category) => <option key={category}>{category}</option>)}
                </select>
                : <input {...props} autoFocus={name === "name"} value={draft[name]} disabled={name === "stock_min_milli" && !draft.controls_stock}
                  onChange={(event) => update(name, event.target.value)} />}
            </label>
          ))}
          {product && <>
            <label>Unidad
              <select value={draft.unit_type} onChange={(event) => update("unit_type", event.target.value)}>
                <option value="unit">Unidad</option><option value="kg">Kilogramo</option><option value="variable">Importe variable</option>
              </select>
            </label>
            {draft.unit_type === "kg" && <label>PLU de balanza
              <input inputMode="numeric" maxLength={5} value={draft.scale_plu}
                onChange={(event) => update("scale_plu", event.target.value)} />
            </label>}
            {variable ? <div className="web-amount-preview">El importe se ingresa en Caja.</div>
              : <div className="web-amount-preview"><span>Precio calculado</span><output>{price == null ? "—" : formatMoney(price)}</output></div>}
            <label className="web-check">
              <input type="checkbox" checked={!variable && draft.controls_stock} disabled={variable}
                onChange={(event) => update("controls_stock", event.target.checked)} />
              Controla stock
            </label>
          </>}
          <label className="web-check"><input type="checkbox" checked={draft.active}
            onChange={(event) => update("active", event.target.checked)} />Activo</label>
        </fieldset>
        {error && <p className="web-error" role="alert">{error}</p>}
        <div className="web-manage-actions">
          <button type="button" className="web-quiet" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="web-primary" disabled={busy}>{busy ? "Guardando…" : product ? "Guardar producto" : "Guardar proveedor"}</button>
        </div>
      </form>
    </section>
  );
}

export function Management({ client, entity, visible }) {
  const [showReal, setShowReal] = useState(true);
  if (entity !== "products") return <TestManagement client={client} entity={entity} visible={visible} />;
  return (
    <div hidden={!visible}>
      <div className="web-page-heading web-catalog-choice" role="group" aria-label="Tipo de catálogo">
        <button className="web-quiet" type="button" aria-pressed={showReal} onClick={() => setShowReal(true)}>Catálogo real</button>
        <button className="web-quiet" type="button" aria-pressed={!showReal} onClick={() => setShowReal(false)}>Catálogo de prueba</button>
      </div>
      {showReal ? <RealProducts client={client} visible={visible} />
        : <TestManagement client={client} entity={entity} visible={visible} />}
    </div>
  );
}

function TestManagement({ client, entity, visible }) {
  const product = entity === "products";
  const label = product ? "Productos" : "Proveedores";
  const [catalog, setCatalog] = useState([]);
  const [editor, setEditor] = useState(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const inFlight = useRef(null);

  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    setError("");
    try {
      const records = product
        ? (await getTestCatalog(client, controller.signal)).products
        : await getTestSuppliersWithPurchaseTotals(client, controller.signal);
      if (!controller.signal.aborted) setCatalog(records);
    } catch (failure) {
      if (!controller.signal.aborted) setError(operationErrors[failure.code] ?? "No se pudo cargar la lista.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [client, product]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh, visible]);

  function edit(record) {
    setNotice("");
    setEditor({ record, id: record?.id ?? crypto.randomUUID() });
  }

  const term = normalizeSearch(query);
  const matching = catalog.filter((item) => [item.name, item.code, item.barcode, item.legal_name, item.cuit].some((value) =>
    normalizeSearch(value).includes(term)));
  return (
    <div hidden={!visible}>
      <div className="web-page-heading">
        <h1>{label}</h1>
        <button className="web-primary" type="button" disabled={!!editor || loading || !!error} onClick={() => edit(null)}>
          {product ? "Nuevo producto" : "Nuevo proveedor"}
        </button>
      </div>
      <div className="web-manage">
        <section className="web-card" aria-label={`Lista de ${label.toLowerCase()}`}>
          <div className="web-card-heading">
            <label>Buscar {label.toLowerCase()}<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
            <button className="web-quiet" type="button" disabled={loading || !!editor} onClick={refresh}>Actualizar</button>
          </div>
          {notice && <p className="web-success" role="status">{notice}</p>}
          {error && <p className="web-error" role="alert">{error}</p>}
          {loading ? <p className="web-muted" role="status">Cargando…</p>
            : !matching.length ? <p className="web-muted">Sin resultados.</p>
            : <ul className="web-products">
              {matching.map((record) => (
                <li key={record.id}>
                  <button type="button" disabled={!!editor} onClick={() => edit(record)}>
                    <span><strong>{record.name}</strong>
                      <small>{[record.code ?? record.legal_name, record.active ? "Activo" : "Inactivo"].filter(Boolean).join(" · ")}</small>
                    </span>
                    {product ? <span className="web-product-price"><strong>{record.unit_type === "variable" ? "Importe variable" : formatMoney(record.price_cents)}</strong>
                      <small>{record.stock_milli == null ? "Sin control de stock" : `Stock ${formatQuantity(record.stock_milli)}`}</small>
                    </span> : <span className="web-supplier-total"><strong>{formatMoney(record.purchase_total_cents)}</strong>
                      <small>{record.purchase_count} {record.purchase_count === 1 ? "compra" : "compras"} en total</small>
                    </span>}
                  </button>
                </li>
              ))}
            </ul>}
        </section>
        {editor && <CatalogEditor key={editor.id} entity={entity} editor={editor} client={client}
          categoryOptions={product ? productCategoryOptions(catalog) : undefined}
          onClose={() => setEditor(null)} onSaved={(saved) => {
            setEditor(null);
            setNotice(`${saved.name} guardado.`);
            void refresh();
          }} />}
      </div>
    </div>
  );
}
