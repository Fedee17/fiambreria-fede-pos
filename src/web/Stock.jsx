import { useCallback, useEffect, useRef, useState } from "react";
import { quantityToMilli } from "../../electron/database/valueConverters.mjs";
import { adjustmentTypes } from "../data/inventoryStore.js";
import { formatQuantity } from "./checkoutModel.js";
import { isLowStock, stockAmount as amount } from "./stockModel.js";
import { adjustTestStock, getTestCatalog, getTestStockHistory } from "./supabase.js";
import { usePendingOperation } from "./usePendingOperation.js";

const origins = { sale: "Venta", purchase: "Compra", adjustment: "Ajuste" };
const dateTime = new Intl.DateTimeFormat("es-AR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires",
});
const messages = {
  "22023": "Revisá la cantidad y el motivo del ajuste.",
  P1201: "El producto ya no controla stock. La existencia no cambió.",
};

function StockHistory({ history, loading }) {
  return (
    <section className="web-card" aria-labelledby="stock-history-title">
      <h2 id="stock-history-title">Movimientos recientes</h2>
      {loading ? <p className="web-muted" role="status">Cargando movimientos…</p>
        : !history.length ? <p className="web-muted">No hay movimientos para esta selección.</p> :
        <ul className="web-history web-movements">
          {history.map((movement) => (
            <li key={`${movement.source}:${movement.source_id}:${movement.product_id}`}>
              <div>
                <strong>{movement.product_name}</strong>
                <small>{adjustmentTypes.find(({ key }) => key === movement.adjustment_type)?.label ?? origins[movement.source]} · {dateTime.format(new Date(movement.created_at))}</small>
                {movement.reason && <small>{movement.reason}</small>}
              </div>
              <div>
                <strong>{movement.quantity_milli > 0 ? "+" : ""}{amount(movement.quantity_milli, movement.unit_type)}</strong>
                <small>{formatQuantity(movement.before_milli)} → {amount(movement.after_milli, movement.unit_type)}</small>
              </div>
            </li>
          ))}
        </ul>}
    </section>
  );
}

function AdjustmentForm({ product, disabled, onSubmit }) {
  const [type, setType] = useState("correction_in");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  function submit(event) {
    event.preventDefault();
    try {
      const milli = quantityToMilli(quantity.trim(), "Cantidad");
      if (!milli || !reason.trim()) throw new Error("Ingresá una cantidad distinta de cero y un motivo.");
      if (product.unit_type === "unit" && milli % 1000 !== 0) throw new Error("Usá una cantidad entera para este producto.");
      setError("");
      const direction = adjustmentTypes.find(({ key }) => key === type).direction;
      onSubmit({ p_request_id: crypto.randomUUID(), p_product_id: product.id,
        p_quantity_milli: direction === "out" ? -milli : milli, p_reason: reason.trim(), p_type: type });
    } catch (failure) {
      setError(failure.message.includes("Cantidad") ? "Ingresá una cantidad válida dentro del rango." : failure.message);
    }
  }

  return (
    <form className="web-manage-form" onSubmit={submit}>
      <label>Tipo de ajuste
        <select value={type} disabled={disabled} onChange={(event) => setType(event.target.value)}>
          {adjustmentTypes.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label>Cantidad del ajuste ({product.unit_type === "kg" ? "kg" : "unidades"})
        <input required inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)}
          disabled={disabled} />
      </label>
      <label>Motivo
        <input required maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} disabled={disabled} />
      </label>
      {error && <p className="web-error" role="alert">{error}</p>}
      <button className="web-primary" disabled={disabled}>Registrar ajuste de prueba</button>
    </form>
  );
}

export function Stock({ client, userId, target = null, visible }) {
  const [selection, setSelection] = useState({ target: null, id: "" });
  const [state, setState] = useState({ products: [], history: [], loading: true, error: "" });
  const [adjustedId, setAdjustedId] = useState(null);
  const [formVersion, setFormVersion] = useState(0);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const inFlight = useRef(null);
  const heading = useRef(null);

  useEffect(() => {
    if (visible) heading.current?.focus();
  }, [visible]);

  const adjustment = usePendingOperation({
    key: `pos-test-stock:${client.supabaseUrl}:${userId}`,
    send: (request) => adjustTestStock(client, request),
    messages,
    uncertainMessage: "No se pudo verificar el ajuste. Reintentá la misma confirmación.",
    onSuccess: (_, request) => {
      setAdjustedId(request.p_product_id);
      setFormVersion((previous) => previous + 1);
      setRefreshVersion((previous) => previous + 1);
    },
    onRejected: (code) => {
      if (code === "P1201") setRefreshVersion((previous) => previous + 1);
    },
  });

  const requestedId = selection.target === target ? selection.id : target.id;
  const selectedId = adjustment.pending?.p_product_id ?? requestedId;
  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setState((previous) => ({ ...previous, loading: true, error: "" }));
    try {
      const [{ products }, history] = await Promise.all([
        getTestCatalog(client, controller.signal), getTestStockHistory(client, selectedId || null, controller.signal),
      ]);
      if (!controller.signal.aborted) setState({ products, history, selectedId, loading: false, error: "" });
    } catch {
      if (!controller.signal.aborted) setState((previous) => ({
        ...previous, selectedId, loading: false, error: "No se pudo actualizar el stock y sus movimientos.",
      }));
    }
  }, [client, selectedId]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh, refreshVersion, visible]);

  const product = state.products.find(({ id }) => id === selectedId);
  const loading = state.loading || state.selectedId !== selectedId;
  const controlsStock = product?.stock_milli != null;
  const lowStock = isLowStock(product);
  return (
    <div hidden={!visible}>
      <div className="web-page-heading">
        <h1 ref={heading} tabIndex={-1}>Stock</h1>
        <button type="button" className="web-quiet" disabled={loading || adjustment.busy} onClick={refresh}>Actualizar</button>
      </div>
      <div className="web-stock">
        <section className="web-card" aria-labelledby="stock-adjust-title">
          <h2 id="stock-adjust-title">Existencias y ajustes</h2>
          {state.error && <p className="web-error" role="alert">{state.error}</p>}
          {adjustment.error && <p className="web-error" role="alert">{adjustment.error}</p>}
          {adjustment.storageError && <p className="web-error" role="alert">No se puede recuperar el ajuste en este navegador.</p>}
          {adjustedId && adjustedId === selectedId && <p className="web-success" role="status">Ajuste de prueba registrado.</p>}
          <label className="web-stock-select">Producto
            <select value={selectedId} onChange={(event) => {
              setAdjustedId(null);
              adjustment.clearError();
              setSelection({ target, id: event.target.value });
            }} disabled={loading || !!adjustment.pending}>
              <option value="">Todos los productos</option>
              {selectedId && !product && <option value={selectedId}>
                {loading ? "Cargando producto…" : "Producto no disponible"}
              </option>}
              {state.products.map((item) => <option key={item.id} value={item.id}>
                {item.name} · {item.code}{item.active ? "" : " (inactivo)"}
              </option>)}
            </select>
          </label>
          {product && <dl className="web-summary web-stock-values">
            <div><dt>Existencia</dt><dd>{product.stock_milli == null ? "Sin control" : amount(product.stock_milli, product.unit_type)}</dd></div>
            {product.stock_min_milli != null && <div><dt>Stock mínimo</dt><dd>{amount(product.stock_min_milli, product.unit_type)}</dd></div>}
          </dl>}
          {lowStock && <p className="web-warning">Existencia en el mínimo o por debajo.</p>}
          {adjustment.pending && <div className="web-pending">
            <p>Hay un ajuste pendiente de confirmar.</p>
            <button type="button" className="web-primary" disabled={adjustment.busy || adjustment.storageError}
              onClick={() => adjustment.submit(adjustment.pending)}>{adjustment.busy ? "Confirmando…" : "Reintentar confirmación"}</button>
          </div>}
          {controlsStock && <div hidden={!!adjustment.pending}><AdjustmentForm key={`${product.id}:${formVersion}`} product={product}
            disabled={loading || !!state.error || adjustment.storageError} onSubmit={(request) => {
              setAdjustedId(null);
              void adjustment.submit(request);
            }} /></div>}
          {!controlsStock && !adjustment.pending && <p className="web-muted">
              {product ? "Este producto no genera movimientos nuevos." : "Elegí un producto para consultar su existencia o registrar un ajuste."}
            </p>}
        </section>
        <StockHistory history={state.error ? [] : state.history} loading={loading} />
      </div>
    </div>
  );
}
