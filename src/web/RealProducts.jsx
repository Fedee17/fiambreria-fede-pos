import { useEffect, useRef, useState } from "react";
import { moneyToCents } from "../../electron/database/valueConverters.mjs";
import { scaledText } from "./catalogModel.js";
import { formatMoney } from "./checkoutModel.js";
import { getRealProducts, saveRealProductPrice } from "./supabase.js";

const pageSize = 50;

function ProductPriceEditor({ client, product, onClose, onSaved }) {
  const [price, setPrice] = useState(scaledText(product.price_cents || null, 100, 2));
  const [active, setActive] = useState(product.active);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);

  async function submit(event) {
    event.preventDefault();
    if (saving.current) return;
    let cents;
    try {
      cents = price.trim() ? moneyToCents(price, "Precio de venta") : 0;
      if (active && cents <= 0) throw new Error("Ingresá un precio mayor que cero para activar el producto.");
    } catch {
      setError(active ? "Ingresá un precio válido mayor que cero para activar el producto." : "Ingresá un precio válido.");
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const { data, error: failure } = await saveRealProductPrice(client, product, cents, active);
      if (failure) throw failure;
      onSaved(data);
    } catch (failure) {
      setError(failure.code === "P1003" ? "El producto cambió. Cerrá la ficha y actualizá la lista."
        : "No se pudo guardar el precio. Actualizá antes de reintentar.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="web-card" aria-labelledby="real-product-price">
      <h2 id="real-product-price">{product.name}</h2>
      <p className="web-muted">{product.code}</p>
      <form className="web-manage-form" onSubmit={submit}>
        <fieldset className="web-manage-fields" disabled={busy}>
          <label>Precio de venta
            <input inputMode="decimal" autoFocus value={price} onChange={(event) => {
              setPrice(event.target.value);
              setError("");
            }} />
          </label>
          <label className="web-check"><input type="checkbox" checked={active}
            onChange={(event) => {
              setActive(event.target.checked);
              setError("");
            }} />Activo en Caja</label>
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
        {editor && <ProductPriceEditor key={editor.id} client={client} product={editor} onClose={() => setEditor(null)}
          onSaved={(saved) => {
            setEditor(null);
            setNotice(`${saved.name} guardado.`);
            loadPage(offset);
          }} />}
      </div>
    </>
  );
}
