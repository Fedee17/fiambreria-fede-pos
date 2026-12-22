import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CheckCircle } from "@phosphor-icons/react";
import { OwnerSwitch } from "../OwnerSwitch.jsx";
import { cashierOwners } from "../data/cashierOwners.js";
import { Catalog, focusSearch } from "./Catalog.jsx";
import { FiscalPaymentDialog } from "./FiscalPaymentDialog.jsx";
import { Home } from "./Home.jsx";
import { OpenSales } from "./OpenSales.jsx";
import { CashClosing } from "./CashClosing.jsx";
import { SaleHistory } from "./SaleHistory.jsx";
import { ReceiptPrintDialog } from "./ReceiptPrintDialog.jsx";
import { SaleDetail, SaleTicket } from "./SaleTicket.jsx";
import { defaultPaymentDraft, PaymentModal } from "../PaymentModal.jsx";
import {
  businessDateTime, checkoutRequest, formatMoney, formatQuantity, heavyWeight, missingWeight, nextWeighingText, scaleTicketQuantity, ticketItem, ticketSubtotal,
} from "./checkoutModel.js";
import { chargedSale, discountQueued } from "./offlineSales.js";
import { readCatalog, saveCatalog } from "./catalogCache.js";
import { getProducts } from "./supabase.js";
import { useCheckout } from "./useCheckout.js";
import { useOfflineSales } from "./useOfflineSales.js";
import { serverRejected } from "./usePendingOperation.js";
import { createDraft, finishSale, hasContent, resumeSale, saleNumber, startNextSale, switchSaleOwner } from "./openSales.js";
import { useOpenSales } from "./useOpenSales.js";
import { promotedItem } from "./promotionModel.js";

function describeItem(row, products) {
  const product = products.get(row.productId ?? row.id);
  // A weight not typed yet is not a mistake: the line just has no amount.
  if (product && product.unit_type !== "variable" && missingWeight(row.quantity)) return { ...row, missingQuantity: true };
  try {
    return { ...row, item: promotedItem(ticketItem(product, row.quantity, row.variableAmount)) };
  } catch (error) {
    return { ...row, error: error.message };
  }
}

// Warn and keep selling: a weight typed in grams is pointed out, with one click to fix it.
function HeavyWarning({ lines, onUse }) {
  return (
    <ul className="web-warning">{lines.map(({ id, name, item, suggestion }) => (
      <li key={id}><strong>Revisá el peso</strong> · {name} · {formatQuantity(item.milli)} kg
        {suggestion && <button type="button" className="cashier-link" onClick={() => onUse(id, suggestion)}>Usar {suggestion} kg</button>}</li>
    ))}</ul>
  );
}

function OfflineNotice({ offline, waiting, rejected, onRetry }) {
  const count = waiting.length;
  return <>
    {(offline || count > 0) && <p className="web-warning cashier-offline" role="status">
      {[offline && "Sin conexión", count > 0 && `${count} ${count === 1 ? "venta" : "ventas"} por registrar`].filter(Boolean).join(" · ")}
    </p>}
    {rejected.length > 0 && <div className="web-error cashier-offline" role="alert">
      <strong>No se pudo registrar:</strong>
      <ul>{rejected.map(({ request, sale }) => <li key={request.p_request_id}>
        {businessDateTime.format(new Date(request.p_sold_at))} · {formatMoney(sale?.total_cents ?? request.p_subtotal_cents)}
        {sale && <> · {sale.items.map(({ name }) => name).join(", ")}</>}
      </li>)}</ul>
      <button type="button" className="web-quiet" onClick={onRetry}>Reintentar</button>
    </div>}
  </>;
}

// The total with the cents smaller.
function TotalAmount({ cents }) {
  const text = formatMoney(cents);
  const comma = text.lastIndexOf(",");
  // The length lets the sign shrink long totals so they stay on one line.
  return <span style={{ "--chars": text.length }}>{text.slice(0, comma)}<small>{text.slice(comma)}</small></span>;
}

const catalogTimeoutMs = 60000;

export function Cashier({ client, keys, signal, visible, homeVisible, canManage, onOpenCashier, onOpenStock, simulateFiscalSale }) {
  const [catalog, setCatalog] = useState({ products: [], loading: true, error: "" });
  const sales = useOpenSales(keys.sales);
  const { rows, reference, ownerSlot } = sales.active;
  const drafts = [sales.active, ...sales.parked];
  const openDrafts = drafts.filter(hasContent);
  const [paymentDraft, setPaymentDraft] = useState(defaultPaymentDraft);
  // false, true, or the id of the sale to show unfolded.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [salesVersion, setSalesVersion] = useState(0);
  const [cashOpen, setCashOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [fiscalPayment, setFiscalPayment] = useState(null);
  const [ticketToPrint, setTicketToPrint] = useState(null);
  const checkoutDialogOpen = paymentOpen || fiscalPayment !== null || ticketToPrint !== null;
  const [receipt, setReceipt] = useState(null);
  const [quantityFocus, setQuantityFocus] = useState(null);
  const [authError, setAuthError] = useState("");
  const searchRef = useRef(null);
  const openSalesHeading = useRef(null);
  const checkoutSection = useRef(null);
  const payButton = useRef(null);
  const catalogRequest = useRef(null);
  const catalogLoaded = useRef(false);
  const refreshing = useRef(false);
  const previousDraft = useRef(sales.active.id);
  const focusOnReturn = useRef(true);

  const offlineSales = useOfflineSales(client, {
    key: keys.offlineSales,
    signal,
    onRegistered: () => refresh({ background: true }),
    onReconnect: () => { if (!refreshing.current) void refresh({ background: catalogLoaded.current }); },
  });
  const { setOffline } = offlineSales;

  const refresh = useCallback(async ({ background = false } = {}) => {
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    refreshing.current = true;
    setCatalog((previous) => ({ ...previous, loading: !background, updating: background, error: "", updateError: "" }));
    try {
      // The catalog of the last visit is ready at once, with or without connection.
      const saved = catalogLoaded.current ? null : await readCatalog(keys.catalog);
      if (saved && !controller.signal.aborted) {
        catalogLoaded.current = true;
        setCatalog({ products: saved, loading: false, updating: true, error: "" });
      }
      const products = await getProducts(client, AbortSignal.any([controller.signal, AbortSignal.timeout(catalogTimeoutMs)]));
      if (!controller.signal.aborted) {
        void saveCatalog(keys.catalog, products);
        setOffline(false);
        catalogLoaded.current = true;
        setCatalog({ products, loading: false, error: "" });
      }
    } catch (failure) {
      if (controller.signal.aborted) return;
      const lost = !serverRejected(failure);
      setOffline(lost);
      setCatalog((previous) => ({
        ...previous, loading: false, updating: false,
        // Caja keeps selling with the catalog it has; the notice above already says there is no connection.
        ...(background || catalogLoaded.current ? { updateError: lost ? "" : "No se pudo actualizar el catálogo." }
          : { error: "No se pudo cargar el catálogo." }),
      }));
    } finally {
      if (catalogRequest.current === controller) refreshing.current = false;
    }
  }, [client, keys.catalog, setOffline]);

  useEffect(() => {
    if (!visible) return;
    void refresh({ background: catalogLoaded.current });
    return () => catalogRequest.current?.abort();
  }, [refresh, visible]);

  function closeDraft(id) {
    if (!drafts.some((draft) => draft.id === id)) return;
    const saved = sales.change((state) => finishSale(
      state, id, createDraft(undefined, state.nextNumber, state.active.ownerSlot),
    ));
    if (!saved) throw new Error();
  }

  function showReceipt(result, printTicket) {
    setReceipt(result);
    if (printTicket === true) setTicketToPrint(result);
    setPaymentDraft(defaultPaymentDraft);
    setQuantityFocus(null);
  }

  const checkout = useCheckout(client, {
    key: keys.checkout,
    signal,
    simulateFiscalSale,
    offline: offlineSales.offline || offlineSales.waiting.length > 0,
    beforeClear: (request) => closeDraft(request.p_request_id),
    // No answer: the sale is closed at the counter and sent again, with the same id, until it is registered.
    setAside: ({ printTicket, realSale, soldAt, sale, ...request }, failure) => {
      if (!realSale) return false;
      try {
        offlineSales.add({ request: { ...request, p_sold_at: soldAt ?? new Date().toISOString() }, sale });
        closeDraft(request.p_request_id);
      } catch {
        return false;
      }
      setOffline(!serverRejected(failure));
      if (sale) showReceipt({ total_cents: sale.total_cents, change_cents: sale.change_cents, real_sale: true, sale }, printTicket);
      return true;
    },
    onSuccess: (result, request) => {
      showReceipt(result, request.printTicket);
      // In the background, so the search stays ready for the next customer.
      void refresh({ background: true });
    },
    onRejected: (_code, request) => {
      // The message is about that ticket: show it, even if another one was being served.
      if (sales.change((state) => resumeSale(state, request.p_request_id))) {
        setPaymentDraft(defaultPaymentDraft);
        setReceipt(null);
      }
      void refresh();
    },
  });
  // Closed while a sale was being confirmed or set aside: finish what was left halfway.
  const resume = useRef(() => {
    try {
      for (const { request } of offlineSales.queue) closeDraft(request.p_request_id);
    } catch {
      return;
    }
    if (checkout.pending?.realSale) void checkout.submit(checkout.pending);
  });
  useEffect(() => resume.current(), []);

  // Only the sale being confirmed is locked; the next customers can be served meanwhile.
  const pendingId = checkout.pending?.p_request_id;
  const pendingSale = drafts.find(({ id }) => id === pendingId);
  const locked = sales.active.id === pendingId;

  // Caja opens with the cursor in the search. It is disabled while the catalog loads or a payment is
  // being confirmed: wait until it can take the focus.
  useLayoutEffect(() => {
    if (!visible) focusOnReturn.current = true;
    if (!visible || locked || checkoutDialogOpen || catalog.loading) return;
    if (focusOnReturn.current || previousDraft.current !== sales.active.id) {
      focusOnReturn.current = false;
      previousDraft.current = sales.active.id;
      focusSearch(searchRef);
    }
  }, [sales.active.id, ownerSlot, visible, locked, checkoutDialogOpen, catalog.loading]);

  const catalogProducts = useMemo(() => discountQueued(catalog.products, offlineSales.queue), [catalog.products, offlineSales.queue]);
  const products = new Map(catalogProducts.map((product) => [product.id, product]));
  const realCatalog = true;
  const searchProducts = catalogProducts.filter(({ real }) => (real === true) === realCatalog);
  // Without a catalog nothing is known about the products: that is not an error.
  const lines = rows.map((row) => (catalog.loading || catalog.error) && !products.size ? row : describeItem(row, products));
  const items = lines.flatMap(({ item }) => item ? [item] : []);
  const shortages = items.filter((item) => item.insufficient).length;
  const savings = items.reduce((sum, item) => sum + (item.discount ?? 0), 0);
  const heavyLines = lines.flatMap((line) => {
    const heavy = line.item && line.unitType === "kg" && heavyWeight(line.quantity);
    return heavy ? [{ ...line, ...heavy }] : [];
  });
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
    // A payment typed for the previous total must not survive a ticket change (stale cash and change).
    setPaymentDraft(defaultPaymentDraft);
    setReceipt(null);
    checkout.clearError();
    return sales.change((state) => ({
      ...state, active: { ...state.active, rows: typeof nextRows === "function" ? nextRows(state.active.rows) : nextRows },
    }));
  }

  function switchSale(update) {
    if (sales.error || !sales.change(update)) return false;
    setPaymentDraft(defaultPaymentDraft);
    setReceipt(null);
    setQuantityFocus(null);
    checkout.clearError();
    focusOnReturn.current = true;
    return true;
  }

  function openCashier() {
    focusOnReturn.current = true;
    onOpenCashier();
  }

  function resumeFromHome(id) {
    if (sales.error) return;
    if (id === sales.active.id || switchSale((state) => resumeSale(state, id))) openCashier();
  }

  function saveAndStart() {
    if (!hasContent(sales.active)) {
      focusSearch(searchRef);
      return;
    }
    switchSale((state) => startNextSale(state, createDraft(undefined, state.nextNumber, state.active.ownerSlot)));
  }

  function discardDraft(draft) {
    if (draft.id === pendingId || sales.error) return;
    if (draft.rows.length && !window.confirm(`¿Descartar el borrador ${saleNumber(draft)}?`)) return;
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
      if (checkoutDialogOpen || historyOpen || cashOpen || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "F2" && !sales.error) {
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
        if (isWeight) return previous.map((row) => row.id === product.id ? { ...row, quantity: nextWeighingText(product, row.quantity) } : row);
        return previous.map((row) => row.id === product.id
          ? { ...row, quantity: /^\d+$/.test(row.quantity) ? String(BigInt(row.quantity) + 1n) : "1" } : row);
      }
      return [...previous, {
        id: product.id, name: product.name, unitType: product.unit_type, quantity: scaleQuantity ?? (isWeight ? "" : "1"),
        ...(product.real && { real: true }),
      }];
    });
  }

  function setQuantity(id, quantity) {
    setQuantityFocus(null);
    editTicket((previous) => previous.map((row) => row.id === id ? { ...row, quantity } : row));
  }

  function addScale(product, weight, amountCents) {
    const previous = rows.find(({ id }) => id === product.id);
    const quantity = scaleTicketQuantity(product, weight, amountCents, previous?.quantity.replace(/\+$/, "") || null);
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
    && !catalog.loading
    && !catalog.error && !checkout.storageError && !offlineSales.error && !sales.error && !checkout.pending && !checkout.busy;

  function requestPayment() {
    if (ready) {
      setPaymentOpen(true);
    } else {
      const missing = lines.find((line) => line.missingQuantity);
      (missing ? document.getElementById(`quantity-${missing.id}`) : checkoutSection.current)?.focus();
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
    const request = checkoutRequest(sales.active.id, items, fiscalPayment, true, reference, ownerSlot);
    setFiscalPayment(null);
    const soldAt = new Date().toISOString();
    void checkout.submit({
      ...request, ...options, ...(realCatalog && { realSale: true, soldAt, sale: chargedSale(items, fiscalPayment, soldAt) }),
    });
  }

  return (
    <>
    <div className="web-cashier-view cashier-workspace" hidden={!visible}>
      <div className="cashier-main">
        <header className="cashier-toolbar">
          <h1>Caja</h1>
          <div className="cashier-owner-row" role="group" aria-label="Cambiar dueño">
            {cashierOwners.map(({ slot, name }) => (
              <OwnerSwitch key={slot} owner={name} count={openDrafts.filter((draft) => draft.ownerSlot === slot).length}
                selected={ownerSlot === slot} disabled={sales.error}
                onClick={() => switchSale((state) => switchSaleOwner(state, slot))} />
            ))}
          </div>
          <button type="button" className="cashier-link" onClick={signOut}
            disabled={!!checkout.pending || checkout.busy || offlineSales.offline || offlineSales.queue.length > 0}>Cerrar sesión</button>
        </header>
        <div className="cashier-notices">
          <OfflineNotice {...offlineSales} onRetry={offlineSales.retryRejected} />
          {authError && <p className="web-error" role="alert">{authError}</p>}
        </div>
        <Catalog key={`${sales.active.id}:${realCatalog}`} {...catalog} products={searchProducts} realCatalog={realCatalog}
          disabled={locked || sales.error} readerActive={visible && !checkoutDialogOpen && !historyOpen && !cashOpen}
          onAdd={add} onAddScale={addScale} onAddVariable={addVariable} onRestoreQuantity={setQuantity} draftId={sales.active.id} onRefresh={refresh} searchRef={searchRef} />
        <SaleTicket sale={sales.active} lines={lines} quantityFocus={quantityFocus} disabled={locked || sales.error} storageError={sales.error}
          update={setQuantity} onQuantityDone={() => focusSearch(searchRef)}
          remove={(id) => { setQuantityFocus(null); editTicket(rows.filter((row) => row.id !== id)); }} />
        <footer className="cashier-bottom">
          <OpenSales drafts={openDrafts} activeId={sales.active.id} totalFor={draftTotal} pendingId={pendingId} disabled={sales.error}
            headingRef={openSalesHeading} onDiscard={discardDraft}
            onResume={(id) => id === sales.active.id ? focusSearch(searchRef) : switchSale((state) => resumeSale(state, id))} />
          <div className="cashier-links">
            <button type="button" className="cashier-link" onClick={() => setHistoryOpen(true)}>Historial de ventas</button>
            <button type="button" className="cashier-link" onClick={() => setCashOpen(true)}>Cierre de caja</button>
            <button type="button" className="cashier-link" onClick={() => refresh({ background: catalogLoaded.current })}
              disabled={catalog.loading || catalog.updating}>Actualizar catálogo</button>
          </div>
        </footer>
      </div>
      <aside className="cashier-sign" aria-label="Venta y cobro">
        <header className="cashier-sign-header">
          <h2>Venta <strong>{saleNumber(sales.active)}</strong></h2>
          {!sales.error && <span><CheckCircle size={16} weight="fill" aria-hidden="true" /> Guardado</span>}
        </header>
        <SaleDetail lines={lines} />
        <section className="cashier-totals" aria-label="Cobro" ref={checkoutSection} tabIndex={-1}>
          {(checkout.storageError || offlineSales.error) && <p className="web-error" role="alert">
            No se puede recuperar el estado de Caja en este navegador. Verificá la sesión antes de cobrar.
          </p>}
          {checkout.error && <p className="web-error" role="alert">{checkout.error}</p>}
          {receipt && <div className="web-success" role="status">
            <strong>{receipt.invoice
              ? `Factura ${receipt.invoice.type === 1 ? "A" : "B"} simulada · N.º ${receipt.invoice.number}`
              : receipt.sale ? "Venta cobrada" : receipt.real_sale ? "Venta registrada" : "Venta de prueba registrada"}</strong>
            <span>Total {formatMoney(receipt.total_cents)}{receipt.change_cents != null
              ? ` · Vuelto ${formatMoney(receipt.change_cents)}` : ""}</span>
          </div>}
          {checkout.pending && <div className="web-pending">
            <p>{checkout.pending.fiscalType
              ? "Hay una factura de prueba pendiente. Reintentá para verificar el mismo comprobante."
              : pendingSale ? `Venta ${saleNumber(pendingSale)} sin confirmar.` : "Confirmación pendiente."}</p>
            <button type="button" className="web-primary" disabled={checkout.busy || checkout.storageError}
              onClick={() => checkout.submit(checkout.pending)}>
              {checkout.busy ? "Confirmando…" : "Reintentar confirmación"}
            </button>
          </div>}
          {!locked && <>
            {totalError && <p className="web-error" role="alert">{totalError}</p>}
            {heavyLines.length > 0 && <HeavyWarning lines={heavyLines} onUse={(id, quantity) => {
              setQuantity(id, quantity);
              focusSearch(searchRef);
            }} />}
            {/* Stock policy: warn and keep selling. The server still checks the stock shown did not change. */}
            {shortages > 0 && <p className="web-warning">Stock insuficiente en {shortages} {shortages === 1 ? "producto" : "productos"}</p>}
            <div className="cashier-charge">
              <div className="cashier-total">
                <h2>Total</h2>
                {savings > 0 && <p>Ahorró {formatMoney(savings)}</p>}
                <strong>{rows.length && subtotal == null ? "—" : <TotalAmount cents={subtotal ?? 0} />}</strong>
              </div>
              <button ref={payButton} type="button" aria-keyshortcuts="F4"
                disabled={!ready} onClick={requestPayment}><kbd>F4</kbd> Cobrar</button>
            </div>
          </>}
          <button type="button" className="cashier-park" aria-keyshortcuts="F2" disabled={sales.error || !rows.length}
            onClick={saveAndStart}>F2 · Guardar y abrir otra venta</button>
        </section>
      </aside>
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
    {homeVisible && <Home client={client} drafts={openDrafts} activeId={sales.active.id} totalFor={draftTotal}
      salesError={sales.error} checkoutPending={!!checkout.pending} canManage={canManage}
      onResume={resumeFromHome} onOpenCashier={openCashier} onOpenHistory={(saleId) => setHistoryOpen(saleId ?? true)} salesVersion={salesVersion}
      onOpenStock={onOpenStock} />}
    {cashOpen && <CashClosing client={client} ownerSlot={ownerSlot} onClose={() => setCashOpen(false)}
      blocked={offlineSales.offline || offlineSales.queue.length > 0} />}
    {historyOpen && <SaleHistory client={client} saleId={historyOpen} realCatalog={realCatalog} ownerSlot={ownerSlot}
      onReturned={() => { refresh(); setSalesVersion((value) => value + 1); }} onClose={() => setHistoryOpen(false)} />}
    {ticketToPrint && <ReceiptPrintDialog client={client} receipt={ticketToPrint} onClose={() => {
      setTicketToPrint(null);
      focusSearch(searchRef);
    }} />}
    </>
  );
}
