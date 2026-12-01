import { useCallback, useEffect, useRef, useState } from "react";
import { getPurchaseDocumentType } from "../data/purchaseDocuments.js";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { PurchaseForm } from "./PurchaseForm.jsx";
import { confirmTestPurchase, getTestCatalog, getTestPurchases } from "./supabase.js";
import { usePendingOperation } from "./usePendingOperation.js";

const rejectionMessages = {
  P1101: "Ya existe una compra de ese proveedor con el mismo comprobante.",
  P1102: "Cambió un producto o proveedor. Revisá el catálogo e intentá de nuevo.",
  "22007": "Ingresá una fecha de comprobante válida.",
  "22008": "Ingresá una fecha de comprobante válida.",
  "22023": "Revisá el comprobante, las líneas y el total de la compra.",
};

function PurchaseHistory({ history, suppliers, supplierId, onSelect, disabled, loading, error }) {
  return (
    <section className="web-card" aria-labelledby="purchase-history-title">
      <h2 id="purchase-history-title">Compras recientes</h2>
      <label className="web-history-filter">Filtrar por proveedor
        <select value={supplierId} onChange={(event) => onSelect(event.target.value)} disabled={disabled}>
          <option value="">Todos los proveedores</option>
          {suppliers.map(({ id, name, active }) =>
            <option key={id} value={id}>{name}{active ? "" : " (inactivo)"}</option>)}
        </select>
      </label>
      {loading ? <p className="web-muted" role="status">Cargando historial…</p>
        : error ? <p className="web-muted">Volvé a actualizar para consultar el historial.</p>
        : !history.length ? <p className="web-muted">{supplierId ? "Este proveedor no tiene compras de prueba." : "Todavía no hay compras de prueba."}</p> : (
        <ul className="web-history">
          {history.map((purchase) => (
            <li key={purchase.id}>
              <details>
                <summary>
                  <strong>{purchase.supplier_name}</strong> · {formatMoney(purchase.total_cents)}
                  <small>{getPurchaseDocumentType(purchase.document_type)?.label} {purchase.document_identity} · {purchase.document_date}</small>
                </summary>
                <ul>
                  {purchase.items.map((item) => <li key={item.product_id}>
                    <strong>{item.product_name}</strong> · {formatQuantity(item.quantity_milli)} {item.unit_type === "kg" ? "kg" : "u."}
                    <small>Precio {formatMoney(item.price_before_cents)} → {formatMoney(item.price_after_cents)}</small>
                  </li>)}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Purchases({ client, userId, visible }) {
  const [state, setState] = useState({ products: [], suppliers: [], history: [], loading: true, error: "" });
  const [supplierId, setSupplierId] = useState("");
  const [notice, setNotice] = useState("");
  const [formVersion, setFormVersion] = useState(0);
  const inFlight = useRef(null);

  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setState((previous) => ({ ...previous, loading: true, error: "" }));
    try {
      const [catalog, history] = await Promise.all([
        getTestCatalog(client, controller.signal), getTestPurchases(client, supplierId, controller.signal),
      ]);
      if (!controller.signal.aborted) setState({ ...catalog, history, loading: false, error: "" });
    } catch {
      if (!controller.signal.aborted) setState((previous) => ({
        ...previous, loading: false, error: "No se pudieron cargar compras y catálogo.",
      }));
    }
  }, [client, supplierId]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh, visible]);

  const purchase = usePendingOperation({
    key: `pos-test-purchase:${client.supabaseUrl}:${userId}`,
    send: (request) => confirmTestPurchase(client, request),
    messages: rejectionMessages,
    uncertainMessage: "No se pudo verificar la compra. Reintentá la misma confirmación.",
    onSuccess: (result) => {
      setNotice(`Compra de prueba registrada por ${formatMoney(result.total_cents)}.`);
      setFormVersion((previous) => previous + 1);
      void refresh();
    },
    onRejected: (code) => { if (code === "P1102") void refresh(); },
  });

  const products = new Map(state.products.filter(({ active }) => active).map((item) => [item.id, item]));
  const suppliers = state.suppliers.filter(({ active }) => active);
  return (
    <div hidden={!visible}>
      <div className="web-page-heading">
        <h1>Compras</h1>
        <button type="button" className="web-quiet" disabled={state.loading || purchase.busy} onClick={refresh}>Actualizar</button>
      </div>
      {notice && <p className="web-success" role="status">{notice}</p>}
      <div className="web-purchases">
        <section className="web-card" aria-labelledby="new-purchase-title">
          <h2 id="new-purchase-title">Nueva compra</h2>
          {state.error && <p className="web-error" role="alert">{state.error}</p>}
          {purchase.error && <p className="web-error" role="alert">{purchase.error}</p>}
          {purchase.storageError && <p className="web-error" role="alert">No se puede recuperar la compra en este navegador.</p>}
          {purchase.pending && <div className="web-pending">
            <p>Hay una compra pendiente de confirmar.</p>
            <button className="web-primary" type="button" disabled={purchase.busy || purchase.storageError}
              onClick={() => purchase.submit(purchase.pending)}>{purchase.busy ? "Confirmando…" : "Reintentar confirmación"}</button>
          </div>}
          {state.loading && <p className="web-muted" role="status">Cargando compras y catálogo…</p>}
          {!state.loading && !state.error && (!products.size || !suppliers.length) &&
            <p className="web-muted">Cargá un proveedor activo y al menos un producto activo para iniciar.</p>}
          <div hidden={!!purchase.pending || state.loading || !!state.error || purchase.storageError || !products.size || !suppliers.length}>
            <PurchaseForm key={formVersion} products={products} suppliers={suppliers} onSubmit={(request) => {
              setNotice("");
              void purchase.submit(request);
            }} />
          </div>
        </section>
        <PurchaseHistory history={state.history} suppliers={state.suppliers} supplierId={supplierId}
          loading={state.loading} error={state.error} disabled={!state.suppliers.length || purchase.busy}
          onSelect={(id) => {
            if (id === supplierId) return;
            setState((previous) => ({ ...previous, loading: true }));
            setSupplierId(id);
          }} />
      </div>
    </div>
  );
}
