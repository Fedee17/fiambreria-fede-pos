import { useCallback, useEffect, useRef, useState } from "react";
import { Catalog } from "./Catalog.jsx";
import { Payment } from "./Payment.jsx";
import {
  checkoutRequest, defaultPayment, formatMoney, formatQuantity, paymentPlan, ticketItem, ticketSubtotal,
} from "./checkoutModel.js";
import { getProducts } from "./supabase.js";
import { useCheckout } from "./useCheckout.js";

function describeItem(row, products) {
  try {
    return { ...row, item: ticketItem(products.get(row.id), row.quantity) };
  } catch (error) {
    return { ...row, error: error.message };
  }
}

function TicketLines({ lines, update, remove, quantityFocus }) {
  return (
    <ul className="web-ticket" aria-label="Productos del ticket">
      {lines.map(({ id, name, unitType, quantity, item, error }) => (
        <li key={id}>
          <strong>{name}</strong>
          <label>{unitType === "kg" ? "Peso (kg)" : "Cantidad"}
            <input inputMode={unitType === "kg" ? "decimal" : "numeric"} value={quantity}
              ref={quantityFocus === id ? (element) => element?.focus() : undefined}
              aria-label={`${unitType === "kg" ? "Peso (kg)" : "Cantidad"} · ${name}`}
              aria-invalid={!!error} aria-describedby={error ? `error-${id}` : undefined}
              onChange={(event) => update(id, event.target.value)} />
          </label>
          <span className="web-line-total">
            {item && <span className="web-ticket-price">{formatMoney(item.product.price_cents)} {unitType === "kg" ? "/ kg" : "/ unidad"}</span>}
            <strong>{item ? formatMoney(item.subtotal) : "—"}</strong>
          </span>
          <button type="button" className="web-remove" aria-label={`Quitar ${name}`} onClick={() => remove(id)}>Quitar</button>
          {error && <small className="web-error" id={`error-${id}`}>{error}</small>}
        </li>
      ))}
    </ul>
  );
}

function StockWarning({ shortages, acknowledged, setAcknowledged }) {
  return (
    <div className="web-warning">
      <strong>Stock insuficiente</strong>
      <ul>{shortages.map(({ product, milli }) => (
        <li key={product.id}>{product.name} · disponible {formatQuantity(product.stock_milli)} · solicitado {formatQuantity(milli)}</li>
      ))}</ul>
      <label className="web-check">
        <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
        Confirmo continuar con la existencia indicada
      </label>
    </div>
  );
}

export function Cashier({ client, userId, visible }) {
  const [catalog, setCatalog] = useState({ products: [], loading: true, error: "" });
  const [rows, setRows] = useState([]);
  const [payment, setPayment] = useState(defaultPayment);
  const [acknowledged, setAcknowledged] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [quantityFocus, setQuantityFocus] = useState(null);
  const [authError, setAuthError] = useState("");
  const searchRef = useRef(null);
  const catalogRequest = useRef(null);

  const refresh = useCallback(async () => {
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    setAcknowledged(false);
    setCatalog((previous) => ({ ...previous, loading: true, error: "" }));
    try {
      const products = await getProducts(client, controller.signal);
      if (!controller.signal.aborted) setCatalog({ products, loading: false, error: "" });
    } catch {
      if (!controller.signal.aborted) setCatalog((previous) => ({
        ...previous, loading: false, error: "No se pudo cargar el catálogo. Volvé a actualizar.",
      }));
    }
  }, [client]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    return () => catalogRequest.current?.abort();
  }, [refresh, visible]);

  const checkout = useCheckout(client, userId, (result) => {
    setReceipt(result);
    setRows([]);
    setPayment(defaultPayment);
    setQuantityFocus(null);
    void refresh();
  }, refresh);

  const products = new Map(catalog.products.map((product) => [product.id, product]));
  const lines = rows.map((row) => describeItem(row, products));
  const items = lines.flatMap(({ item }) => item ? [item] : []);
  const shortages = items.filter((item) => item.insufficient);
  let subtotal;
  let plan;
  let paymentError = "";
  if (items.length && items.length === lines.length) {
    try {
      subtotal = ticketSubtotal(items);
      plan = paymentPlan(subtotal, payment);
    } catch (error) {
      paymentError = error.message;
    }
  }

  function editTicket(nextRows) {
    setAcknowledged(false);
    setReceipt(null);
    checkout.clearError();
    setRows(nextRows);
  }

  function add(product) {
    const isWeight = product.unit_type === "kg";
    setQuantityFocus(isWeight ? product.id : null);
    editTicket((previous) => {
      if (previous.some((row) => row.id === product.id)) {
        if (isWeight) return previous;
        return previous.map((row) => row.id === product.id
          ? { ...row, quantity: /^\d+$/.test(row.quantity) ? String(BigInt(row.quantity) + 1n) : "1" } : row);
      }
      return [...previous, { id: product.id, name: product.name, unitType: product.unit_type, quantity: isWeight ? "" : "1" }];
    });
  }

  async function signOut() {
    setAuthError("");
    try {
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw error;
    } catch {
      setAuthError("No se pudo cerrar la sesión. Volvé a intentar.");
    }
  }

  const ready = plan && (!shortages.length || acknowledged) && !catalog.loading
    && !catalog.error && !checkout.storageError && !checkout.busy && !checkout.pending;

  function submit(event) {
    event.preventDefault();
    if (ready) void checkout.submit(checkoutRequest(crypto.randomUUID(), items, payment, plan, acknowledged));
  }

  return (
    <>
      <div className="web-page-heading">
        <h1>Caja</h1>
        <button className="web-quiet" onClick={signOut} disabled={!!checkout.pending || checkout.busy}>Cerrar sesión</button>
      </div>
      {authError && <p className="web-error" role="alert">{authError}</p>}
      <div className="web-cashier">
        <div className="web-sale">
          <Catalog {...catalog} disabled={!!checkout.pending || checkout.busy}
            onAdd={add} onRefresh={refresh} searchRef={searchRef} />
          <section className="web-card" aria-labelledby="ticket-title">
            <div className="web-card-heading">
              <h2 id="ticket-title">Venta actual</h2>
              <small>{rows.length} {rows.length === 1 ? "ítem" : "ítems"}</small>
            </div>
            {rows.length ? <fieldset className="web-ticket-fields" disabled={!!checkout.pending || checkout.busy}>
              <TicketLines lines={lines} quantityFocus={quantityFocus}
                update={(id, quantity) => { setQuantityFocus(null); editTicket(rows.map((row) => row.id === id ? { ...row, quantity } : row)); }}
                remove={(id) => { setQuantityFocus(null); editTicket(rows.filter((row) => row.id !== id)); }} />
            </fieldset> : <p className="web-empty">Buscá un producto para empezar la venta.</p>}
          </section>
        </div>
        <section className="web-card" aria-labelledby="checkout-title">
          <h2 id="checkout-title">Cobro</h2>
          {checkout.storageError && <p className="web-error" role="alert">
            No se puede recuperar el estado de Caja en este navegador. Verificá la sesión antes de cobrar.
          </p>}
          {checkout.error && <p className="web-error" role="alert">{checkout.error}</p>}
          {receipt && <div className="web-success" role="status">
            <strong>Venta de prueba registrada</strong>
            <span>Total {formatMoney(receipt.total_cents)}{receipt.change_cents != null
              ? ` · Vuelto ${formatMoney(receipt.change_cents)}` : ""}</span>
            <small>Operación {receipt.id}</small>
          </div>}
          {checkout.pending ? <div className="web-pending">
            <p>Hay una confirmación pendiente. Podés verificarla con el mismo ticket.</p>
            <button type="button" className="web-primary" disabled={checkout.busy || checkout.storageError}
              onClick={() => checkout.submit(checkout.pending)}>
              {checkout.busy ? "Confirmando…" : "Reintentar confirmación"}
            </button>
          </div> : (
            <form onSubmit={submit} className="web-checkout">
              <div className="web-sale-total">
                <span>Total de la venta</span><strong>{rows.length && subtotal == null ? "—" : formatMoney(subtotal ?? 0)}</strong>
              </div>
              {shortages.length > 0 && <StockWarning shortages={shortages} acknowledged={acknowledged} setAcknowledged={setAcknowledged} />}
              {rows.length > 0 && <Payment payment={payment} update={(key, value) => setPayment({ ...payment, [key]: value })}
                plan={plan} error={paymentError} />}
              <div className="web-charge">
                {plan && plan.totalCents !== subtotal &&
                  <div><span>Total a cobrar</span><strong>{formatMoney(plan.totalCents)}</strong></div>}
                <button className="web-primary" disabled={!ready}>{checkout.busy ? "Confirmando…" : "Confirmar venta de prueba"}</button>
              </div>
            </form>
          )}
        </section>
      </div>
    </>
  );
}
