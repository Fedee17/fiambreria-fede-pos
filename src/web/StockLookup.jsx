import { useEffect, useRef, useState } from "react";
import { businessDateTime, formatMoney, formatQuantity } from "./checkoutModel.js";
import { adjustRealStock, findRealProductByBarcode, getRealProducts, getRealStockDetail } from "./supabase.js";
import { parseQuantityMilli } from "./numberInput.js";
import { useBarcodeReader } from "./useBarcodeReader.js";
import { saleNumber } from "./openSales.js";
import { isLowStock, stockAmount } from "./stockModel.js";
import "./stock.css";

const pageSize = 25;
const movementNames = {
  receipt: "Ingreso", sale: "Venta", adjustment: "Ajuste", return: "Venta anulada", receipt_void: "Compra anulada",
};
// Usual stock adjustment reasons; a recount takes the counted stock instead of a difference.
const adjustmentReasons = [
  ["count", "Recuento"], ["waste", "Vencimiento o merma"], ["breakage", "Rotura"], ["own_use", "Consumo propio"],
  ["supplier_return", "Devolución a proveedor"], ["customer_return", "Devolución de cliente"],
  ["correction_in", "Corrección (suma)"], ["correction_out", "Corrección (resta)"],
];
const adjustmentErrors = {
  P1201: "El producto no controla stock.",
  22023: "Revisá la cantidad: los productos por unidad aceptan cantidades enteras.",
};
// Estado de la existencia para pintar la etiqueta: dorada si alcanza, bordó si falta o es negativa.
const levelNames = { negative: "Negativo", short: "En falta" };
function stockLevel(product) {
  if (product?.stock_milli == null) return "unset";
  if (product.stock_milli < 0) return "negative";
  return product.stock_milli === 0 || isLowStock(product) ? "short" : "ok";
}

function StockAdjustment({ client, product, onAdjusted }) {
  const [type, setType] = useState("");
  const [quantity, setQuantity] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // One request id per set of values, so a retry after a lost response is not applied twice.
  const requestId = useRef(crypto.randomUUID());
  const change = (setter) => (event) => {
    requestId.current = crypto.randomUUID();
    setError("");
    setter(event.target.value);
  };

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    let milli;
    try {
      milli = parseQuantityMilli(quantity, type === "count" ? "el stock contado" : "la cantidad");
      if (milli == null || (type !== "count" && milli === 0)) throw new Error("Ingresá una cantidad mayor que cero.");
      if (product.unit_type === "unit" && milli % 1000 !== 0) throw new Error("Ingresá una cantidad entera.");
    } catch (failure) {
      setError(failure.message);
      return;
    }
    setBusy(true);
    try {
      await adjustRealStock(client, requestId.current, product.id, type, milli);
      requestId.current = crypto.randomUUID();
      setType("");
      setQuantity("");
      onAdjusted();
    } catch (failure) {
      setError(adjustmentErrors[failure?.code] ?? "No se pudo ajustar el stock. Volvé a intentar.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="stock-adjust" onSubmit={submit} aria-label="Ajustar stock">
    <fieldset className="stock-reasons">
      <legend>Motivo del ajuste</legend>
      {adjustmentReasons.map(([value, label]) => <label key={value} className="stock-reason">
        <input type="radio" name="stock-reason" required value={value} checked={type === value} onChange={change(setType)} />
        <span>{label}</span>
      </label>)}
    </fieldset>
    <div className="stock-adjust-row">
      <label>{type === "count" ? "Stock contado" : "Cantidad"}
        <input required inputMode="decimal" autoComplete="off" value={quantity} onChange={change(setQuantity)} />
      </label>
      <button type="submit" className="web-primary" disabled={busy || !type}>{busy ? "Ajustando…" : "Ajustar"}</button>
    </div>
    {error && <p className="web-error" role="alert">{error}</p>}
  </form>;
}

function StockDetail({ client, id, initialProduct }) {
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    getRealStockDetail(client, id, offset, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResponse({ offset, attempt, data }); },
      () => { if (!controller.signal.aborted) setResponse({ offset, attempt, error: true }); },
    );
    return () => controller.abort();
  }, [client, id, offset, attempt]);

  const viewed = response?.offset === offset && response.attempt === attempt ? response : null;
  const product = viewed?.data?.product ?? initialProduct;
  const amount = (milli) => milli == null ? "Sin configurar" : stockAmount(milli, product.unit_type);

  if (viewed?.data === null) return <p className="web-muted" role="status">El producto ya no está disponible.</p>;
  const level = stockLevel(product);
  return <div className="stock-detail">
    {product && <section className="stock-product" aria-labelledby="stock-found-title">
      <article className="stock-tag" data-level={level}>
        <div className="stock-tag-body">
          <div className="stock-tag-title">
            <h2 id="stock-found-title">{product.name}</h2>
            <p role="status" className="stock-pill" data-active={Boolean(product.active)}>
              {product.active ? "Activo en Caja" : "Inactivo en Caja"}</p>
          </div>
          <dl className="stock-tag-facts">
            <div><dt>Código de barras</dt><dd>{product.barcode || "Sin configurar"}</dd></div>
            <div><dt>Precio de venta</dt><dd>{product.price_cents > 0 ? formatMoney(product.price_cents) : "Sin precio"}</dd></div>
            <div><dt>Stock mínimo</dt><dd>{amount(product.stock_min_milli)}</dd></div>
          </dl>
        </div>
        <div className="stock-tag-strip">
          <dl>
            <dt>Existencia</dt>
            <dd>{product.stock_milli == null ? "Sin configurar" : <>
              <strong>{formatQuantity(product.stock_milli)}</strong>
              <span>{product.unit_type === "kg" ? "kg" : "u."}</span>
            </>}</dd>
          </dl>
          {levelNames[level] && <span className="stock-flag">{levelNames[level]}</span>}
        </div>
      </article>
      {product.stock_milli != null && product.id && <StockAdjustment client={client} product={product}
        onAdjusted={() => setAttempt((value) => value + 1)} />}
    </section>}
    <section className="stock-history" aria-labelledby="stock-movements-title">
      <div className="stock-history-heading">
        <h2 id="stock-movements-title">Historial de stock</h2>
        <button type="button" className="stock-link" onClick={() => setAttempt((value) => value + 1)}>Actualizar</button>
      </div>
      {!viewed ? <p className="web-muted" role="status">Cargando historial…</p>
        : viewed.error ? <p className="web-error" role="alert">No se pudo consultar el historial. Volvé a actualizar.</p>
        : <>
          {viewed.data.movements.length ? <ul className="stock-movements">
            {viewed.data.movements.map((movement) => (
              <li key={movement.id}>
                <div>
                  <span className="stock-kind" data-kind={movement.kind}>{movementNames[movement.kind]}</span>
                  {movement.reference && <strong>{["sale", "return"].includes(movement.kind)
                    ? saleNumber({ number: movement.reference }) : movement.reference}</strong>}
                  <small>{businessDateTime.format(new Date(movement.created_at))}</small>
                  {movement.documents && <small>{movement.documents} · Recepción {movement.received_on}</small>}
                </div>
                <div>
                  <strong data-sign={Math.sign(movement.quantity_milli)}>
                    {movement.quantity_milli > 0 ? "+" : ""}{amount(movement.quantity_milli)}</strong>
                  <small>{amount(movement.before_milli)} → {amount(movement.after_milli)}</small>
                </div>
              </li>
            ))}
          </ul> : <p className="web-muted">Sin movimientos.</p>}
          {(offset > 0 || viewed.data.has_more) && <div className="web-manage-actions">
            <button type="button" className="web-quiet" disabled={!offset} onClick={() => setOffset(offset - pageSize)}>Anterior</button>
            <button type="button" className="web-quiet" disabled={!viewed.data.has_more} onClick={() => setOffset(offset + pageSize)}>Siguiente</button>
          </div>}
        </>}
    </section>
  </div>;
}

export function StockLookup({ client, initialProductId, onCreate, onOpenReceipts }) {
  const [barcode, setBarcode] = useState("");
  const [result, setResult] = useState(() => initialProductId ? { id: initialProductId } : null);
  const search = useRef(null);
  const request = useRef(null);

  useEffect(() => () => request.current?.abort(), []);

  async function lookup(value, scanned = false) {
    const code = value.trim();
    if (!code) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBarcode(code);
    setResult({ code, loading: true });
    try {
      const product = code.length <= 80 ? await findRealProductByBarcode(client, code, controller.signal) : null;
      const page = !product && !scanned ? await getRealProducts(client, code, 0, controller.signal) : null;
      if (!controller.signal.aborted) {
        const exact = product ?? page?.products.find((item) => item.code === code);
        setResult(exact ? { id: exact.id, product: exact } : {
          code, products: page?.products ?? [], hasMore: page?.has_more,
          canCreate: scanned || /^[0-9]{6,14}$/.test(code),
        });
        setBarcode("");
      }
    } catch {
      if (!controller.signal.aborted) setResult({ code, error: true });
    }
  }

  useBarcodeReader({
    enabled: true,
    searchRef: search,
    onRead(code) {
      void lookup(code, true);
      return true;
    },
  });

  return (
    <section className="stock-page" aria-labelledby="stock-lookup-title">
      <div className="stock-heading">
        <h1 id="stock-lookup-title">Stock</h1>
        <button type="button" className="stock-link" onClick={onOpenReceipts}>Ingresar mercadería</button>
        <button type="button" className="web-quiet" onClick={() => onCreate("")}>Nuevo producto</button>
      </div>
      <form className="stock-search" onSubmit={(event) => {
        event.preventDefault();
        void lookup(barcode);
      }}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 8v8M11 8v8M14 8v8M17 8v8" />
        </svg>
        <label className="stock-search-field"><span className="web-visually-hidden">Nombre o código de barras</span>
          <input ref={search} type="search" autoFocus={!initialProductId} autoComplete="off" maxLength={150}
            value={barcode} placeholder="Buscá un producto o escaneá el envase" onChange={(event) => {
              request.current?.abort();
              setBarcode(event.target.value);
              setResult(null);
            }} />
        </label>
        <button type="submit" className="web-primary" disabled={!barcode.trim()}>Buscar</button>
      </form>
      {result?.loading && <p className="web-muted" role="status">Buscando…</p>}
      {result?.error && <p className="web-error" role="alert">No se pudo consultar el catálogo. Volvé a buscar.</p>}
      {result?.products && (result.products.length ? <>
        <ul className="stock-results" aria-label="Productos encontrados">
          {result.products.map((product) => <li key={product.id}>
            <button type="button" onClick={() => setResult({ id: product.id, product })}>
              <strong>{product.name}</strong>
              <span data-level={stockLevel(product)}>
                {product.stock_milli == null ? "Sin configurar" : stockAmount(product.stock_milli, product.unit_type)}</span>
            </button>
          </li>)}
        </ul>
        {result.hasMore && <p className="web-muted">Hay más coincidencias.</p>}
      </> : <div className="stock-empty">
        <p className="web-muted" role="status">No se encontró «{result.code}» en el catálogo.</p>
        {result.canCreate && <button type="button" className="web-primary" onClick={() => onCreate(result.code)}>Crear con este código</button>}
      </div>)}
      {result?.id && <StockDetail key={result.id} client={client} id={result.id} initialProduct={result.product} />}
    </section>
  );
}
