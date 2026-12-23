import { useEffect, useRef, useState } from "react";
import { businessDateTime, formatMoney } from "./checkoutModel.js";
import { adjustRealStock, findRealProductByBarcode, getRealProducts, getRealStockDetail } from "./supabase.js";
import { parseQuantityMilli } from "./numberInput.js";
import { useBarcodeReader } from "./useBarcodeReader.js";
import { saleNumber } from "./openSales.js";
import { isLowStock, stockAmount } from "./stockModel.js";
import "./stock.css";

const pageSize = 25;
const typingPause = 200;
const movementNames = {
  receipt: "Ingreso", sale: "Venta", adjustment: "Ajuste", return: "Venta anulada", receipt_void: "Compra anulada",
};
// Usual stock adjustment reasons; a recount takes the counted stock instead of a difference.
const adjustmentReasons = [
  ["count", "Recuento"], ["waste", "Vencimiento o merma"], ["breakage", "Rotura"], ["own_use", "Consumo propio"],
];
const otherReasons = [
  ["supplier_return", "Devolución a proveedor"], ["customer_return", "Devolución de cliente"],
  ["correction_in", "Corrección (suma)"], ["correction_out", "Corrección (resta)"],
];
const adjustmentErrors = {
  P1201: "El producto no controla stock.",
  22023: "Revisá la cantidad: los productos por unidad aceptan cantidades enteras.",
};
// Estado de la existencia: solo lo que falta o es negativo va en bordó.
const levelNames = { negative: "Negativo", short: "En falta" };
function stockLevel(product) {
  if (product?.stock_milli == null) return "unset";
  if (product.stock_milli < 0) return "negative";
  return product.stock_milli === 0 || isLowStock(product) ? "short" : "ok";
}

function StockAdjustment({ client, product, onAdjusted, onScan }) {
  const [type, setType] = useState("count");
  const [quantity, setQuantity] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const quantityInput = useRef(null);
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
    // The quantity has the focus: a code from a slow reader lands here and is not a quantity.
    if (/^[0-9]{8,14}$/.test(quantity.trim())) return onScan(quantity);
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
      const adjusted = await adjustRealStock(client, requestId.current, product.id, type, milli);
      requestId.current = crypto.randomUUID();
      setType("count");
      setQuantity("");
      onAdjusted(adjusted.stock_milli);
    } catch (failure) {
      setError(adjustmentErrors[failure?.code] ?? "No se pudo ajustar el stock. Volvé a intentar.");
    } finally {
      setBusy(false);
    }
  }

  const isOther = otherReasons.some(([value]) => value === type);
  return <form className="stock-adjust" onSubmit={submit} aria-label="Ajustar stock">
    <fieldset className="stock-reasons">
      <legend className="web-visually-hidden">Motivo del ajuste</legend>
      {adjustmentReasons.map(([value, label]) => <label key={value} className="stock-reason">
        {/* A pointer click goes on to the quantity; arrow keys (detail 0) keep moving between reasons. */}
        <input type="radio" name="stock-reason" value={value} checked={type === value} onChange={change(setType)}
          onClick={(event) => { if (event.detail) quantityInput.current.focus(); }} />
        <span>{label}</span>
      </label>)}
      <select className="stock-reason-other" aria-label="Otro motivo" data-active={isOther}
        value={isOther ? type : ""} onChange={change(setType)}>
        <option value="" disabled hidden>Otro motivo</option>
        {otherReasons.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </fieldset>
    <div className="stock-adjust-row">
      <label>{type === "count" ? "Stock contado" : "Cantidad"} ({product.unit_type === "kg" ? "kg" : "u."})
        {/* data-quantity-id lets the reader recognise a scan here instead of taking it as a quantity. */}
        <input ref={quantityInput} autoFocus required inputMode="decimal" autoComplete="off" data-quantity-id={product.id}
          value={quantity} onChange={change(setQuantity)} />
      </label>
      <button type="submit" className="web-primary" disabled={busy}>{busy ? "Ajustando…" : "Ajustar"}</button>
    </div>
    {error && <p className="web-error" role="alert">{error}</p>}
  </form>;
}

function StockDetail({ client, id, initialProduct, onAdjusted, onScan }) {
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState(null);
  const [product, setProduct] = useState(initialProduct);

  useEffect(() => {
    const controller = new AbortController();
    getRealStockDetail(client, id, offset, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setResponse({ offset, attempt, data });
        if (data) setProduct(data.product);
      },
      () => { if (!controller.signal.aborted) setResponse({ offset, attempt, error: true }); },
    );
    return () => controller.abort();
  }, [client, id, offset, attempt]);

  const viewed = response?.offset === offset && response.attempt === attempt ? response : null;
  const amount = (milli) => stockAmount(milli, product.unit_type);

  if (viewed?.data === null) return <p className="web-muted" role="status">El producto ya no está disponible.</p>;
  const level = stockLevel(product);
  return <div className="stock-detail">
    {product && <section aria-labelledby="stock-found-title">
      <div className="stock-product">
        <div>
          <h2 id="stock-found-title">{product.name}</h2>
          <ul className="stock-facts" aria-label="Datos del producto">
            {!product.active && <li><strong>Inactivo en Caja</strong></li>}
            <li>{product.price_cents > 0 ? formatMoney(product.price_cents) : "Sin precio"}</li>
            {product.stock_min_milli != null && <li>Mínimo {amount(product.stock_min_milli)}</li>}
            {product.barcode && <li>Código {product.barcode}</li>}
          </ul>
        </div>
        <p className="stock-level" data-level={level} role="status">
          <span>{levelNames[level] ?? "Existencia"}</span>
          <strong>{product.stock_milli == null ? "Sin configurar" : amount(product.stock_milli)}</strong>
        </p>
      </div>
      {product.stock_milli != null && <StockAdjustment client={client} product={product} onScan={onScan}
        onAdjusted={(stock) => {
          setProduct({ ...product, stock_milli: stock });
          setOffset(0);
          setAttempt((value) => value + 1);
          onAdjusted(stock);
        }} />}
    </section>}
    <section className="stock-history" aria-labelledby="stock-movements-title">
      <div className="stock-history-heading">
        <h2 id="stock-movements-title">Movimientos</h2>
        <button type="button" className="stock-link" onClick={() => setAttempt((value) => value + 1)}>Actualizar</button>
      </div>
      {!viewed ? <p className="web-muted" role="status">Cargando movimientos…</p>
        : viewed.error ? <p className="web-error" role="alert">No se pudo consultar el historial. Volvé a actualizar.</p>
        : <>
          {viewed.data.movements.length ? <ul className="stock-movements">
            {viewed.data.movements.map((movement) => (
              <li key={movement.id}>
                <small>{businessDateTime.format(new Date(movement.created_at))}</small>
                <span>{movementNames[movement.kind]}
                  {movement.reference && <> · {["sale", "return"].includes(movement.kind)
                    ? saleNumber({ number: movement.reference }) : movement.reference}</>}
                  {movement.documents && <small> · {movement.documents} · Recepción {movement.received_on}</small>}
                </span>
                <strong>{movement.quantity_milli > 0 ? "+" : ""}{amount(movement.quantity_milli)}</strong>
                <small>{amount(movement.before_milli)} → {amount(movement.after_milli)}</small>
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
  const [text, setText] = useState("");
  const [found, setFound] = useState(null);
  // "loading", "error" or nothing: the list on screen stays until the new one arrives.
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState(() => initialProductId ? { id: initialProductId, opening: 0 } : null);
  const search = useRef(null);
  const request = useRef(null);
  const typing = useRef(null);

  function stopLookup() {
    window.clearTimeout(typing.current);
    request.current?.abort();
    setStatus("");
  }
  useEffect(() => () => {
    window.clearTimeout(typing.current);
    request.current?.abort();
  }, []);

  const open = (product) => setSelected((current) => ({ id: product.id, product, opening: (current?.opening ?? 0) + 1 }));

  // Enter opens the exact match or the only one; with several, it goes on to the list.
  function enter(list) {
    const product = list.products.find((item) => item.barcode === list.code || item.code === list.code)
      ?? (list.products.length === 1 ? list.products[0] : null);
    setFound({ ...list, entered: product ? undefined : crypto.randomUUID() });
    if (product) open(product);
  }

  async function lookup(value, origin) {
    stopLookup();
    const code = value.trim();
    if (!code) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus("loading");
    try {
      const product = origin !== "typing" && code.length <= 80
        ? await findRealProductByBarcode(client, code, controller.signal) : null;
      const page = !product && origin !== "scan" ? await getRealProducts(client, code, 0, controller.signal) : null;
      if (controller.signal.aborted) return;
      setStatus("");
      if (product) {
        setText("");
        setFound(null);
        open(product);
        return;
      }
      const products = page?.products ?? [];
      const list = {
        code, products: [...products.filter((item) => item.active), ...products.filter((item) => !item.active)],
        hasMore: page?.has_more, canCreate: origin === "scan" || /^[0-9]{6,14}$/.test(code),
      };
      if (origin === "enter") enter(list);
      else setFound(list);
      if (origin === "scan") setText("");
    } catch {
      if (!controller.signal.aborted) setStatus("error");
    }
  }

  function scan(code) {
    setText(code);
    setFound(null);
    setSelected(null);
    search.current.focus();
    void lookup(code, "scan");
  }

  useBarcodeReader({
    enabled: true,
    searchRef: search,
    onRead(code) {
      scan(code);
      return true;
    },
  });

  function moveInResults(event) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const row = event.target.closest("li");
    const next = event.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling;
    if (!next && event.key === "ArrowDown") return;
    event.preventDefault();
    (next?.querySelector("button") ?? search.current).focus();
  }

  return (
    <section className="stock-page" aria-labelledby="stock-lookup-title">
      <div className="stock-heading">
        <h1 id="stock-lookup-title">Stock</h1>
        <form className="stock-search" role="search" onSubmit={(event) => {
          event.preventDefault();
          if (!status && found?.code === text.trim()) enter(found);
          else void lookup(text, "enter");
        }}>
          <label><span className="web-visually-hidden">Nombre o código de barras</span>
            <input ref={search} type="search" autoFocus={!initialProductId} autoComplete="off" maxLength={150}
              value={text} placeholder="Buscá un producto o escaneá el envase" onChange={(event) => {
                const { value } = event.target;
                stopLookup();
                setText(value);
                setSelected(null);
                if (value.trim()) typing.current = window.setTimeout(() => void lookup(value, "typing"), typingPause);
                else setFound(null);
              }} onKeyDown={(event) => {
                if (event.key !== "ArrowDown" || !found?.products.length) return;
                event.preventDefault();
                document.querySelector(".stock-results button").focus();
              }} />
          </label>
        </form>
        <button type="button" className="stock-link" onClick={onOpenReceipts}>Ingresar mercadería</button>
        <button type="button" className="web-quiet" onClick={() => onCreate("")}>Nuevo producto</button>
      </div>
      {status === "loading" && !found && <p className="web-muted" role="status">Buscando…</p>}
      {status === "error" && <p className="web-error" role="alert">No se pudo consultar el catálogo. Volvé a buscar.</p>}
      {found && !found.products.length && <div className="stock-empty">
        <p className="web-muted" role="status">No se encontró «{found.code}» en el catálogo.</p>
        {found.canCreate && <button type="button" className="web-primary" onClick={() => onCreate(found.code)}>Crear con este código</button>}
      </div>}
      <div className="stock-layout" data-open={Boolean(selected)}>
        {found?.products.length > 0 && <div className="stock-found">
          <ul key={found.entered} className="stock-results" aria-label="Productos encontrados" onKeyDown={moveInResults}>
            {found.products.map((product, index) => <li key={product.id}>
              <button type="button" autoFocus={Boolean(found.entered) && index === 0} data-active={product.active}
                aria-current={product.id === selected?.id || undefined} onClick={() => open(product)}>
                <span>{product.name}</span>
                {!product.active && <small>Inactivo</small>}
                <strong data-level={stockLevel(product)}>
                  {product.stock_milli == null ? <><span aria-hidden="true">—</span><span className="web-visually-hidden">Sin configurar</span></>
                    : stockAmount(product.stock_milli, product.unit_type)}</strong>
              </button>
            </li>)}
          </ul>
          {found.hasMore && <p className="web-muted">Hay más coincidencias.</p>}
        </div>}
        {selected && <div>
          {found?.products.length > 1 && <button type="button" className="stock-link stock-back"
            onClick={() => { setSelected(null); search.current.focus(); }}>Volver a los resultados</button>}
          <StockDetail key={selected.opening} client={client} id={selected.id} initialProduct={selected.product} onScan={scan}
            onAdjusted={(stock) => {
              setFound((list) => list && { ...list, products: list.products.map((item) =>
                item.id === selected.id ? { ...item, stock_milli: stock } : item) });
              // Ready for the next product: typing replaces the previous search.
              if (document.activeElement === search.current) return;
              search.current.focus();
              search.current.select();
            }} />
        </div>}
      </div>
    </section>
  );
}
