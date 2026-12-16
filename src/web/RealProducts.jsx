import { useEffect, useRef, useState } from "react";
import { costToMicros } from "../../electron/database/valueConverters.mjs";
import { catalogDraft, catalogPayload, productCategoryOptions, productFields, scaledText } from "./catalogModel.js";
import { formatMoney } from "./checkoutModel.js";
import { getRealProducts, saveRealProduct } from "./supabase.js";

const pageSize = 50;

function ProductEditor({ client, product, categories, onClose, onSaved }) {
  const [draft, setDraft] = useState(() => ({
    ...catalogDraft("products", product),
    last_purchase_cost_micros: scaledText(product.last_purchase_cost_micros, 1000000),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);

  function change(field, value) {
    setDraft((previous) => ({ ...previous, [field]: value }));
    setError("");
  }

  async function submit(event) {
    event.preventDefault();
    if (saving.current) return;
    let form;
    try {
      form = catalogPayload("products", draft);
      form.price_cents ??= 0;
      try {
        form.last_purchase_cost_micros = costToMicros(draft.last_purchase_cost_micros);
      } catch {
        throw new Error("Ingresá un valor válido para el último costo de compra.");
      }
      if (!form.name.trim()) throw new Error("Ingresá el nombre del producto.");
      if (form.active && form.price_cents <= 0) throw new Error("Ingresá un precio mayor que cero para activar el producto.");
      if (form.unit_type === "unit" && form.stock_min_milli % 1000 !== 0) {
        throw new Error("Ingresá el stock mínimo en unidades enteras.");
      }
    } catch (failure) {
      setError(failure.message);
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const { data, error: failure } = await saveRealProduct(client, product, form);
      if (failure) throw failure;
      onSaved(data);
    } catch (failure) {
      const messages = {
        P1003: "El producto cambió. Cerrá la ficha y actualizá la lista.",
        P1004: "La unidad de venta está asociada a existencias o a un pack.",
        23505: "El código interno, el código de barras o el PLU ya está en uso.",
        22023: "Revisá los campos y el precio antes de guardar.",
      };
      setError(messages[failure.code] ?? "No se pudo guardar el producto. Actualizá antes de reintentar.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="web-card" aria-labelledby="real-product-editor">
      <h2 id="real-product-editor">Editar {product.name}</h2>
      <form className="web-manage-form" onSubmit={submit}>
        <fieldset className="web-manage-fields" disabled={busy}>
          {productFields.map(([key, label, attributes]) => (
            <label key={key}>{label}
              {key === "category"
                ? <select value={draft.category} onChange={(event) => change(key, event.target.value)}>
                  {categories.map((category) => <option key={category}>{category}</option>)}
                </select>
                : <input {...attributes} autoFocus={key === "name"} value={draft[key]}
                  onChange={(event) => change(key, event.target.value)} />}
            </label>
          ))}
          <label>Último costo de compra
            <input inputMode="decimal" value={draft.last_purchase_cost_micros}
              onChange={(event) => change("last_purchase_cost_micros", event.target.value)} />
          </label>
          <label>Unidad de venta
            <select value={draft.unit_type} onChange={(event) => change("unit_type", event.target.value)}>
              <option value="unit">Por unidad</option>
              <option value="kg">Por kilo</option>
            </select>
          </label>
          {draft.unit_type === "kg" && <label>PLU de balanza
            <input inputMode="numeric" maxLength={5} value={draft.scale_plu}
              onChange={(event) => change("scale_plu", event.target.value)} />
          </label>}
          <label className="web-check"><input type="checkbox" checked={draft.active}
            onChange={(event) => change("active", event.target.checked)} />Activo en Caja</label>
        </fieldset>
        {error && <p className="web-error" role="alert">{error}</p>}
        <div className="web-manage-actions">
          <button type="button" className="web-quiet" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="web-primary" disabled={busy}>{busy ? "Guardando…" : "Guardar producto"}</button>
        </div>
      </form>
    </section>
  );
}

export function RealProducts({ client, visible }) {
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
      <div className="web-page-heading"><h1>Productos</h1></div>
      <div className="web-manage">
        <section className="web-card" aria-label="Catálogo real">
          <div className="web-card-heading">
            <label>Buscar productos<input type="search" value={query} maxLength={150} disabled={!!editor}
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
                  <button type="button" disabled={!!editor} onClick={() => {
                    setNotice("");
                    setEditor(product);
                  }}>
                    <span><strong>{product.name}</strong>
                      <small>{product.code} · {product.active ? "Activo" : "Inactivo"}</small></span>
                    <span className="web-product-price">
                      <strong>{product.price_cents > 0 ? formatMoney(product.price_cents) : "Sin precio"}</strong>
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
