import { useCallback, useEffect, useRef, useState } from "react";
import { Catalog } from "./Catalog.jsx";
import { OpenSales } from "./OpenSales.jsx";
import { defaultPaymentDraft, PaymentModal } from "../PaymentModal.jsx";
import {
  checkoutRequest, formatMoney, formatQuantity, stepTicketQuantity, ticketItem, ticketSubtotal,
} from "./checkoutModel.js";
import { getProducts } from "./supabase.js";
import { useCheckout } from "./useCheckout.js";
import { createDraft, finishSale, hasSaleContent, resumeSale, saleReferenceLimit, startNextSale } from "./openSales.js";
import { useOpenSales } from "./useOpenSales.js";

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
          <div className="web-ticket-quantity">
            <button type="button" className="web-quiet" aria-label={`Disminuir ${name}`} disabled={!item} onClick={() => {
              const next = stepTicketQuantity(item.milli, unitType, -1);
              if (next === null) remove(id);
              else update(id, next);
            }}>−</button>
            <label>{unitType === "kg" ? "Peso (kg)" : "Cantidad"}
              <input inputMode={unitType === "kg" ? "decimal" : "numeric"} value={quantity}
                ref={quantityFocus === id ? (element) => element?.focus() : undefined}
                aria-label={`${unitType === "kg" ? "Peso (kg)" : "Cantidad"} · ${name}`}
                aria-invalid={!!error} aria-describedby={error ? `error-${id}` : undefined}
                onChange={(event) => update(id, event.target.value)} />
            </label>
            <button type="button" className="web-quiet" aria-label={`Aumentar ${name}`} disabled={!item && quantity !== ""}
              onClick={() => update(id, stepTicketQuantity(item?.milli ?? 0, unitType, 1))}>+</button>
          </div>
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
  const sales = useOpenSales(`pos-test-open-sales:${client.supabaseUrl}:${userId}`);
  const { rows, reference } = sales.active;
  const [paymentDraft, setPaymentDraft] = useState(defaultPaymentDraft);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [quantityFocus, setQuantityFocus] = useState(null);
  const [authError, setAuthError] = useState("");
  const searchRef = useRef(null);
  const openSalesHeading = useRef(null);
  const checkoutHeading = useRef(null);
  const payButton = useRef(null);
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

  const checkout = useCheckout(client, userId, (result, request) => {
    setReceipt(result);
    sales.change((state) => finishSale(state, request.p_request_id, createDraft()));
    setPaymentDraft(defaultPaymentDraft);
    setQuantityFocus(null);
    void refresh();
  }, refresh);
  const locked = !!checkout.pending || checkout.busy;

  const products = new Map(catalog.products.map((product) => [product.id, product]));
  const lines = rows.map((row) => describeItem(row, products));
  const items = lines.flatMap(({ item }) => item ? [item] : []);
  const shortages = items.filter((item) => item.insufficient);
  let subtotal;
  let totalError = "";
  if (items.length && items.length === lines.length) {
    try {
      subtotal = ticketSubtotal(items);
    } catch (error) {
      totalError = error.message;
    }
  }

  function editTicket(nextRows) {
    setAcknowledged(false);
    setReceipt(null);
    checkout.clearError();
    sales.change((state) => ({
      ...state, active: { ...state.active, rows: typeof nextRows === "function" ? nextRows(state.active.rows) : nextRows },
    }));
  }

  function switchSale(update) {
    if (locked || sales.error || !sales.change(update)) return;
    setPaymentDraft(defaultPaymentDraft);
    setAcknowledged(false);
    setReceipt(null);
    setQuantityFocus(null);
    checkout.clearError();
    searchRef.current?.focus();
  }

  function saveAndStart() {
    switchSale((state) => startNextSale(state, createDraft()));
  }

  useEffect(() => {
    if (!visible) return;
    function handleShortcut(event) {
      if (paymentOpen || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "F2" && !locked && !sales.error && hasSaleContent(sales.active)) {
        event.preventDefault();
        saveAndStart();
      }
      if (event.key === "F3") {
        event.preventDefault();
        openSalesHeading.current?.focus();
      }
      if (event.key === "F4" && (rows.length || locked)) {
        event.preventDefault();
        requestPayment();
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  });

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

  const ready = subtotal > 0 && (!shortages.length || acknowledged) && !catalog.loading
    && !catalog.error && !checkout.storageError && !sales.error && !locked;

  function requestPayment() {
    if (ready) {
      setPaymentOpen(true);
    } else {
      checkoutHeading.current?.focus();
    }
  }

  function closePayment() {
    setPaymentOpen(false);
    payButton.current?.focus();
  }

  function confirmPayment(plan) {
    if (!ready || plan.subtotalCents !== subtotal) return;
    closePayment();
    void checkout.submit(checkoutRequest(sales.active.id, items, plan, acknowledged, reference));
  }

  return (
    <>
      <div className="web-page-heading">
        <h1>Caja</h1>
        <button className="web-quiet" onClick={signOut} disabled={locked}>Cerrar sesión</button>
      </div>
      {authError && <p className="web-error" role="alert">{authError}</p>}
      <div className="web-cashier">
        <div className="web-sale">
          <Catalog {...catalog} disabled={locked || sales.error}
            onAdd={add} onRefresh={refresh} searchRef={searchRef} />
          <section className="web-card" aria-labelledby="ticket-title">
            <div className="web-card-heading">
              <h2 id="ticket-title">Venta actual</h2>
              <small>{rows.length} {rows.length === 1 ? "ítem" : "ítems"}</small>
            </div>
            {sales.error && <p className="web-error" role="alert">No se pueden guardar ventas abiertas en esta pestaña.</p>}
            <fieldset className="web-ticket-fields" disabled={locked || sales.error}>
              <label className="web-sale-reference">Referencia de la venta
                <input value={reference} maxLength={saleReferenceLimit} placeholder="Cliente, pedido o seña"
                  onChange={(event) => {
                    const value = event.target.value;
                    sales.change((state) => ({ ...state, active: { ...state.active, reference: value } }));
                  }} />
              </label>
              {rows.length ? <TicketLines lines={lines} quantityFocus={quantityFocus}
                update={(id, quantity) => { setQuantityFocus(null); editTicket(rows.map((row) => row.id === id ? { ...row, quantity } : row)); }}
                remove={(id) => { setQuantityFocus(null); editTicket(rows.filter((row) => row.id !== id)); }} />
                : <p className="web-empty">Buscá un producto para empezar la venta.</p>}
            </fieldset>
          </section>
        </div>
        <section className="web-card" aria-labelledby="checkout-title">
          <h2 id="checkout-title" ref={checkoutHeading} tabIndex={-1}>Cobro</h2>
          {checkout.storageError && <p className="web-error" role="alert">
            No se puede recuperar el estado de Caja en este navegador. Verificá la sesión antes de cobrar.
          </p>}
          {checkout.error && <p className="web-error" role="alert">{checkout.error}</p>}
          {receipt && <div className="web-success" role="status">
            <strong>Venta de prueba registrada</strong>
            <span>Total {formatMoney(receipt.total_cents)}{receipt.change_cents != null
              ? ` · Vuelto ${formatMoney(receipt.change_cents)}` : ""}</span>
            {receipt.reference && <small>Referencia {receipt.reference}</small>}
            <small>Operación {receipt.id}</small>
          </div>}
          {checkout.pending ? <div className="web-pending">
            <p>Hay una confirmación pendiente. Podés verificarla con el mismo ticket.</p>
            <button type="button" className="web-primary" disabled={checkout.busy || checkout.storageError}
              onClick={() => checkout.submit(checkout.pending)}>
              {checkout.busy ? "Confirmando…" : "Reintentar confirmación"}
            </button>
          </div> : (
            <div className="web-checkout">
              <div className="web-sale-total">
                <span>Total de la venta</span><strong>{rows.length && subtotal == null ? "—" : formatMoney(subtotal ?? 0)}</strong>
              </div>
              {shortages.length > 0 && <StockWarning shortages={shortages} acknowledged={acknowledged} setAcknowledged={setAcknowledged} />}
              {totalError && <p className="web-error" role="alert">{totalError}</p>}
              <button className="web-primary" ref={payButton} type="button" aria-keyshortcuts="F4"
                disabled={!ready} onClick={requestPayment}>Cobrar <kbd>F4</kbd></button>
            </div>
          )}
          <button className="web-quiet web-park-sale" type="button" onClick={saveAndStart} aria-keyshortcuts="F2"
            disabled={locked || sales.error || !hasSaleContent(sales.active)}>
            Guardar y abrir otra venta <kbd>F2</kbd>
          </button>
        </section>
      </div>
      <OpenSales parked={sales.parked} disabled={locked || sales.error} headingRef={openSalesHeading}
        onResume={(id) => switchSale((state) => resumeSale(state, id))} />
      {paymentOpen && <div className="web-payment-layer">
        <PaymentModal subtotalInCents={subtotal} onClose={closePayment} onComplete={confirmPayment}
          draftState={paymentDraft} onDraftChange={setPaymentDraft} />
      </div>}
    </>
  );
}
