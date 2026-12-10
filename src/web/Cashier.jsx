import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CashRegister, Clock } from "@phosphor-icons/react";
import { OwnerSwitch } from "../OwnerSwitch.jsx";
import { cashierOwners, ownerName } from "../data/cashierOwners.js";
import { Catalog } from "./Catalog.jsx";
import { FiscalPaymentDialog } from "./FiscalPaymentDialog.jsx";
import { Home } from "./Home.jsx";
import { OpenSales } from "./OpenSales.jsx";
import { SaleHistory } from "./SaleHistory.jsx";
import { ReceiptPrintDialog } from "./ReceiptPrintDialog.jsx";
import { SaleTicket } from "./SaleTicket.jsx";
import { defaultPaymentDraft, PaymentModal } from "../PaymentModal.jsx";
import {
  checkoutRequest, formatMoney, formatQuantity, scaleTicketQuantity, ticketItem, ticketSubtotal,
} from "./checkoutModel.js";
import { getProducts } from "./supabase.js";
import { useCheckout } from "./useCheckout.js";
import { createDraft, finishSale, resumeSale, saleNumber, startNextSale, switchSaleOwner } from "./openSales.js";
import { useOpenSales } from "./useOpenSales.js";

function describeItem(row, products) {
  try {
    return { ...row, item: ticketItem(products.get(row.productId ?? row.id), row.quantity, row.variableAmount) };
  } catch (error) {
    return { ...row, error: error.message };
  }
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

export function Cashier({ client, keys, signal, visible, homeVisible, canManage, onOpenCashier, onOpenStock, simulateFiscalSale }) {
  const [catalog, setCatalog] = useState({ products: [], loading: true, error: "" });
  const [catalogChoice, setCatalogChoice] = useState(null);
  const sales = useOpenSales(keys.sales);
  const { rows, reference, ownerSlot } = sales.active;
  const drafts = [sales.active, ...sales.parked];
  const [paymentDraft, setPaymentDraft] = useState(defaultPaymentDraft);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [fiscalPayment, setFiscalPayment] = useState(null);
  const [ticketToPrint, setTicketToPrint] = useState(null);
  const checkoutDialogOpen = paymentOpen || fiscalPayment !== null || ticketToPrint !== null;
  const [acknowledged, setAcknowledged] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [quantityFocus, setQuantityFocus] = useState(null);
  const [authError, setAuthError] = useState("");
  const searchRef = useRef(null);
  const openSalesHeading = useRef(null);
  const checkoutHeading = useRef(null);
  const payButton = useRef(null);
  const catalogRequest = useRef(null);
  const previousDraft = useRef(sales.active.id);
  const focusOnReturn = useRef(false);

  useLayoutEffect(() => {
    if (visible && (focusOnReturn.current || previousDraft.current !== sales.active.id)) {
      focusOnReturn.current = false;
      previousDraft.current = sales.active.id;
      searchRef.current?.focus();
    }
  }, [sales.active.id, visible]);

  const refresh = useCallback(async ({ background = false } = {}) => {
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    if (!background) setAcknowledged(false);
    setCatalog((previous) => ({ ...previous, loading: !background, updating: background, error: "", updateError: "" }));
    try {
      const products = await getProducts(client, controller.signal);
      if (!controller.signal.aborted) {
        setAcknowledged(false);
        setCatalog({ products, loading: false, error: "" });
      }
    } catch {
      if (!controller.signal.aborted) setCatalog((previous) => ({
        ...previous, loading: false, updating: false,
        ...(background ? { updateError: "No se pudo actualizar el catálogo." }
          : { error: "No se pudo cargar el catálogo. Volvé a actualizar." }),
      }));
    }
  }, [client]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    return () => catalogRequest.current?.abort();
  }, [refresh, visible]);

  const checkout = useCheckout(client, {
    key: keys.checkout,
    signal,
    simulateFiscalSale,
    beforeClear: (request) => {
      if (!drafts.some(({ id }) => id === request.p_request_id)) return;
      const saved = sales.change((state) => finishSale(
        state, request.p_request_id, createDraft(undefined, state.nextNumber, state.active.ownerSlot),
      ));
      if (!saved) throw new Error();
    },
    onSuccess: (result, request) => {
      setReceipt(result);
      if (request.printTicket === true) setTicketToPrint(result);
      setPaymentDraft(defaultPaymentDraft);
      setQuantityFocus(null);
      void refresh();
    },
    onRejected: () => refresh(),
  });
  const locked = !!checkout.pending || checkout.busy;

  const products = new Map(catalog.products.map((product) => [product.id, product]));
  const hasRealProducts = catalog.products.some(({ real }) => real);
  const realCatalog = rows.length ? rows[0].real === true : catalogChoice ?? hasRealProducts;
  const searchProducts = catalog.products.filter(({ real }) => (real === true) === realCatalog);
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
    return sales.change((state) => ({
      ...state, active: { ...state.active, rows: typeof nextRows === "function" ? nextRows(state.active.rows) : nextRows },
    }));
  }

  function switchSale(update) {
    if (locked || sales.error || !sales.change(update)) return false;
    setPaymentDraft(defaultPaymentDraft);
    setAcknowledged(false);
    setReceipt(null);
    setQuantityFocus(null);
    checkout.clearError();
    return true;
  }

  function openCashier() {
    focusOnReturn.current = true;
    onOpenCashier();
  }

  function resumeFromHome(id) {
    if (locked || sales.error) return;
    if (id === sales.active.id || switchSale((state) => resumeSale(state, id))) openCashier();
  }

  function saveAndStart() {
    switchSale((state) => startNextSale(state, createDraft(undefined, state.nextNumber, state.active.ownerSlot)));
  }

  function discardDraft(draft) {
    if (locked || sales.error || !window.confirm(`¿Descartar el borrador ${saleNumber(draft)}?`)) return;
    const discard = (state) => finishSale(state, draft.id, createDraft(undefined, state.nextNumber, draft.ownerSlot));
    if (draft.id === sales.active.id) switchSale(discard);
    else sales.change(discard);
  }

  function draftTotal(draft) {
    if (draft.id === sales.active.id) return draft.rows.length ? subtotal : 0;
    try {
      return draft.rows.length ? ticketSubtotal(draft.rows.map((row) => {
        const line = describeItem(row, products);
        if (!line.item) throw new Error(line.error);
        return line.item;
      })) : 0;
    } catch {
      return null;
    }
  }

  useEffect(() => {
    if (!visible) return;
    function handleShortcut(event) {
      if (checkoutDialogOpen || historyOpen || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "F2" && !locked && !sales.error) {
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

  function add(product, scaleQuantity) {
    const isWeight = product.unit_type === "kg";
    setQuantityFocus(isWeight && scaleQuantity == null ? product.id : null);
    return editTicket((previous) => {
      if (previous.some((row) => row.id === product.id)) {
        if (scaleQuantity != null) {
          return previous.map((row) => row.id === product.id ? { ...row, quantity: scaleQuantity } : row);
        }
        if (isWeight) return previous;
        return previous.map((row) => row.id === product.id
          ? { ...row, quantity: /^\d+$/.test(row.quantity) ? String(BigInt(row.quantity) + 1n) : "1" } : row);
      }
      return [...previous, {
        id: product.id, name: product.name, unitType: product.unit_type, quantity: scaleQuantity ?? (isWeight ? "" : "1"),
        ...(product.real && { real: true }),
      }];
    });
  }

  function addScale(product, weight, amountCents) {
    const previous = rows.find(({ id }) => id === product.id);
    const quantity = scaleTicketQuantity(product, weight, amountCents, previous?.quantity);
    if (!add(product, quantity)) throw new Error("No se pudo guardar la etiqueta en el ticket.");
  }

  function addVariable(product, amount) {
    const current = products.get(product.id);
    if (current?.unit_type !== "variable") throw new Error("Cambió el artículo. Volvé a buscarlo.");
    ticketItem(current, "1", amount);
    setQuantityFocus(null);
    const line = { id: crypto.randomUUID(), productId: product.id, name: product.name, unitType: "variable", variableAmount: amount };
    if (!editTicket((previous) => [...previous, line])) throw new Error("No se pudo guardar el artículo en el ticket.");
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

  const ready = subtotal > 0 && items.every(({ product }) => (product.real === true) === realCatalog)
    && (!shortages.length || acknowledged) && !catalog.loading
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
    setPaymentOpen(false);
    setFiscalPayment(plan);
  }

  function backToPayment() {
    setFiscalPayment(null);
    setPaymentOpen(true);
  }

  function submitPayment(options) {
    if (!fiscalPayment || !ready || fiscalPayment.subtotalCents !== subtotal || (realCatalog && options.fiscalType != null)) return;
    const request = checkoutRequest(sales.active.id, items, fiscalPayment, acknowledged, reference, ownerSlot);
    setFiscalPayment(null);
    void checkout.submit({ ...request, ...options, ...(realCatalog && { realSale: true }) });
  }

  return (
    <>
    <div className="web-cashier-view cashier-workspace" hidden={!visible}>
      <header className="cashier-toolbar">
        <h1>Caja</h1>
        <div className="cashier-owner-row" role="group" aria-label="Cambiar dueño">
          {cashierOwners.map(({ slot, name }) => (
            <OwnerSwitch key={slot} owner={name} count={drafts.filter((draft) => draft.ownerSlot === slot).length}
              selected={ownerSlot === slot} disabled={locked || sales.error}
              onClick={() => switchSale((state) => switchSaleOwner(state, slot))} />
          ))}
        </div>
        <button className="web-quiet" onClick={signOut} disabled={locked}>Cerrar sesión</button>
      </header>
      {authError && <p className="web-error" role="alert">{authError}</p>}
      <div className="web-cashier">
        <div className="web-sale">
          <div className="cashier-catalog-choice" role="group" aria-label="Catálogo de Caja">
            <button type="button" className="web-quiet" aria-pressed={realCatalog}
              disabled={locked || !!rows.length} onClick={() => setCatalogChoice(true)}>Catálogo real</button>
            <button type="button" className="web-quiet" aria-pressed={!realCatalog}
              disabled={locked || !!rows.length} onClick={() => setCatalogChoice(false)}>Catálogo de prueba</button>
          </div>
          <Catalog key={`${sales.active.id}:${realCatalog}`} {...catalog} products={searchProducts} realCatalog={realCatalog}
            disabled={locked || sales.error} readerActive={visible && !checkoutDialogOpen && !historyOpen}
            onAdd={add} onAddScale={addScale} onAddVariable={addVariable} draftId={sales.active.id} onRefresh={refresh} searchRef={searchRef} />
          <SaleTicket sale={sales.active} lines={lines} quantityFocus={quantityFocus} disabled={locked || sales.error} storageError={sales.error}
            update={(id, quantity) => { setQuantityFocus(null); editTicket(rows.map((row) => row.id === id ? { ...row, quantity } : row)); }}
            remove={(id) => { setQuantityFocus(null); editTicket(rows.filter((row) => row.id !== id)); }} />
        </div>
        <section className="web-card cashier-totals" aria-labelledby="checkout-title">
          <h2 id="checkout-title" ref={checkoutHeading} tabIndex={-1}>Total de la venta</h2>
          {checkout.storageError && <p className="web-error" role="alert">
            No se puede recuperar el estado de Caja en este navegador. Verificá la sesión antes de cobrar.
          </p>}
          {checkout.error && <p className="web-error" role="alert">{checkout.error}</p>}
          {receipt && <div className="web-success" role="status">
            <strong>{receipt.invoice
              ? `Factura ${receipt.invoice.type === 1 ? "A" : "B"} simulada · N.º ${receipt.invoice.number}`
              : receipt.real_sale ? "Venta registrada" : "Venta de prueba registrada"}</strong>
            <span>Total {formatMoney(receipt.total_cents)}{receipt.change_cents != null
              ? ` · Vuelto ${formatMoney(receipt.change_cents)}` : ""}</span>
            {receipt.owner_slot && <small>Dueño: {ownerName(receipt.owner_slot)}</small>}
            <small>{receipt.sale_number ? `Venta ${saleNumber({ number: receipt.sale_number })}` : `Operación ${receipt.id}`}</small>
          </div>}
          {checkout.pending ? <div className="web-pending">
            <p>{checkout.pending.fiscalType
              ? "Hay una factura de prueba pendiente. Reintentá para verificar el mismo comprobante."
              : "Hay una confirmación pendiente. Podés verificarla con el mismo ticket."}</p>
            <button type="button" className="web-primary" disabled={checkout.busy || checkout.storageError}
              onClick={() => checkout.submit(checkout.pending)}>
              {checkout.busy ? "Confirmando…" : "Reintentar confirmación"}
            </button>
          </div> : (
            <div className="web-checkout">
              <div className="web-sale-total">
                <strong>{rows.length && subtotal == null ? "—" : formatMoney(subtotal ?? 0)}</strong>
              </div>
              {shortages.length > 0 && <StockWarning shortages={shortages} acknowledged={acknowledged} setAcknowledged={setAcknowledged} />}
              {totalError && <p className="web-error" role="alert">{totalError}</p>}
              <button className="web-primary cashier-charge-button" ref={payButton} type="button" aria-keyshortcuts="F4"
                disabled={!ready} onClick={requestPayment}><CashRegister size={27} weight="fill" aria-hidden="true" /><kbd>F4</kbd> Cobrar</button>
            </div>
          )}
          <button className="web-quiet web-park-sale" type="button" onClick={saveAndStart} aria-keyshortcuts="F2"
            disabled={locked || sales.error}>
            <Clock size={20} aria-hidden="true" /><kbd>F2</kbd> Guardar y abrir otra venta
          </button>
        </section>
      </div>
      <OpenSales active={sales.active} parked={sales.parked} totalFor={draftTotal} disabled={locked || sales.error}
        headingRef={openSalesHeading} onDiscard={discardDraft}
        onResume={(id) => id === sales.active.id ? searchRef.current?.focus() : switchSale((state) => resumeSale(state, id))} />
      <footer className="cashier-status">
        <span><i aria-hidden="true" /> Caja activa</span>
        <button type="button" className="web-quiet" onClick={() => setHistoryOpen(true)}>Historial de ventas</button>
        <span>Dueño activo: {ownerName(ownerSlot)}</span>
        {!catalog.loading && !catalog.error && <span>Productos: {searchProducts.length}</span>}
        {!sales.error && <span>Guardado automático activo</span>}
        <button type="button" className="web-remove" onClick={() => refresh()}
          disabled={locked || catalog.loading || catalog.updating}>Actualizar catálogo</button>
      </footer>
      {paymentOpen && <div className="web-payment-layer">
        <PaymentModal compact subtotalInCents={subtotal} onClose={closePayment} onComplete={confirmPayment}
          draftState={paymentDraft} onDraftChange={setPaymentDraft} />
      </div>}
      {fiscalPayment && <div className="web-payment-layer">
        <FiscalPaymentDialog totalCents={fiscalPayment.totalCents} onBackToPayment={backToPayment}
          onConfirmInternalSale={(printTicket) => submitPayment({ printTicket })}
          onSimulateInvoice={!realCatalog && simulateFiscalSale ? (fiscalType) => submitPayment({ fiscalType }) : undefined} />
      </div>}
    </div>
    {homeVisible && <Home client={client} drafts={drafts} activeId={sales.active.id}
      salesError={sales.error} checkoutLocked={locked} canManage={canManage}
      onResume={resumeFromHome} onOpenCashier={openCashier} onOpenHistory={() => setHistoryOpen(true)}
      onOpenStock={onOpenStock} />}
    {historyOpen && <SaleHistory client={client} realCatalog={realCatalog} onClose={() => setHistoryOpen(false)} />}
    {ticketToPrint && <ReceiptPrintDialog client={client} receipt={ticketToPrint} onClose={() => {
      setTicketToPrint(null);
      searchRef.current?.focus();
    }} />}
    </>
  );
}
