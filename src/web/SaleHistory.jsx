import { useEffect, useRef, useState } from "react";
import { PAYMENT_METHOD_LABELS } from "../data/paymentLogic.js";
import { ownerName } from "../data/cashierOwners.js";
import { businessDateTime, formatMoney, formatQuantity } from "./checkoutModel.js";
import { saleNumber } from "./openSales.js";
import { lineKey, pendingMilli, refundedCents, returnReasons, returnState } from "./returnModel.js";
import { SaleReturn } from "./SaleReturn.jsx";
import { getRealSaleHistory, getTestSaleHistory } from "./supabase.js";
import "./cashDialogs.css";

const stateLabels = { void: "Anulada", partial: "Devolución parcial" };

const unitLabel = (item) => (item.unit_type === "kg" ? "kg" : "u.");

// Only the history can void: there `onReturn` starts it (one product, or everything without a key)
// and `returnForm` takes the place of the products while it is being filled in.
export function SaleHistoryEntry({ sale, open, onReturn, returnForm }) {
  const state = returnState(sale);
  const severalPending = sale.items.filter((item) => pendingMilli(item) > 0).length > 1;
  return (
    <details className={state === "void" ? "sale-entry sale-entry-void" : "sale-entry"} name="sale-entry" open={open}
      onToggle={(event) => { if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "nearest" }); }}>
      <summary>
        <strong>{saleNumber({ number: sale.sale_number })}</strong>
        <small>{businessDateTime.format(new Date(sale.created_at))} · {ownerName(sale.owner_slot) || "—"}
          {sale.reference && <> · {sale.reference}</>}
          {state && <> · <b>{stateLabels[state]}</b></>}</small>
        <strong className="sale-entry-total">{formatMoney(sale.total_cents)}</strong>
      </summary>
      <div className="sale-entry-body">
        {returnForm ?? <ul className="ticket-rows" aria-label="Productos">
          {sale.items.map((item, index) => <li key={`${item.code}-${index}`}>
            <span>
              {item.name}
              {item.discount_cents > 0 && <small>{item.promotion_name} · −{formatMoney(item.discount_cents)}</small>}
              {state === "partial" && item.returned_milli > 0 && <small><b>{pendingMilli(item) === 0 ? "Devuelto"
                : `Devuelto ${formatQuantity(item.returned_milli)} ${unitLabel(item)}`}</b></small>}
            </span>
            {item.unit_type !== "variable" && <small>{formatQuantity(item.quantity_milli)} {unitLabel(item)} × {formatMoney(item.price_cents)}</small>}
            <strong>{formatMoney(item.subtotal_cents)}</strong>
            {onReturn && severalPending && (pendingMilli(item) > 0
              ? <button type="button" className="web-remove" aria-label={`Anular ${item.name}`} onClick={() => onReturn(lineKey(item))}>Anular</button>
              : <span className="sale-entry-returned" />)}
          </li>)}
        </ul>}
        <div className="sale-entry-side">
          <ul className="ticket-rows" aria-label="Pagos">
            {sale.payments.map((pay) => <li key={pay.method}>
              <span>{PAYMENT_METHOD_LABELS[pay.method]}</span><strong>{formatMoney(pay.payable_cents)}</strong>
            </li>)}
            {sale.cash_received_cents != null && <>
              <li><span>Recibido</span><strong>{formatMoney(sale.cash_received_cents)}</strong></li>
              <li><span>Vuelto</span><strong>{formatMoney(sale.change_cents)}</strong></li>
            </>}
          </ul>
          {state && <>
            <h3>Devuelto{sale.returns.length > 1 && <span>{formatMoney(refundedCents(sale))}</span>}</h3>
            <ul className="ticket-rows">
              {sale.returns.map((entry) => <li key={entry.id}>
                <span>{returnReasons[entry.reason]}
                  <small>{businessDateTime.format(new Date(entry.created_at))} · {ownerName(entry.owner_slot)}</small></span>
                <strong>{formatMoney(entry.refund_cents)}</strong>
              </li>)}
            </ul>
          </>}
          {onReturn && <button type="button" className="web-quiet" onClick={() => onReturn()}>
            {state ? "Anular lo que queda" : "Anular venta"}</button>}
        </div>
      </div>
    </details>
  );
}

// `saleId`: the sale it was opened from (Inicio), already unfolded.
export function SaleHistory({ client, saleId, onClose, realCatalog, ownerSlot, onReturned }) {
  const dialog = useRef(null);
  const searchInput = useRef(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({ value: "" });
  const [result, setResult] = useState(null);
  // The sale being voided and, when it started from one product, that line.
  const [returning, setReturning] = useState(null);
  // After a return the same list stays on screen while it is read again.
  const currentResult = result && (result.search === search || result.search.value === search.value) ? result : null;

  useEffect(() => {
    dialog.current.showModal();
    searchInput.current.focus();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const load = realCatalog ? getRealSaleHistory : getTestSaleHistory;
    load(client, search.value, controller.signal).then(
      (sales) => { if (!controller.signal.aborted) setResult({ search, sales }); },
      () => { if (!controller.signal.aborted) setResult({ search, error: true }); },
    );
    return () => controller.abort();
  }, [client, search, realCatalog]);

  function closeReturn() {
    setReturning(null);
    // The form with the focus goes away: keep the operator on the same sale.
    dialog.current.querySelector(".sale-entry[open] > summary")?.focus();
  }

  return (
    <dialog className="web-card cashier-history-dialog" ref={dialog} onClose={onClose} aria-labelledby="sale-history-title">
      <header>
        <h2 id="sale-history-title">{realCatalog ? "Historial de ventas" : "Historial de ventas de prueba"}</h2>
        <form className="sale-history-search" onSubmit={(event) => { event.preventDefault(); setSearch({ value: query.trim() }); }}>
          <label>Número de venta
            <input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={36}
              placeholder={realCatalog ? "#0001" : "#0001 o TEST-PEDIDO"} ref={searchInput} />
          </label>
          <button className="web-quiet" type="submit">Buscar</button>
        </form>
        <button className="cash-dialog-close" type="button" onClick={() => dialog.current.close()}>Cerrar</button>
      </header>
      {!currentResult ? <p role="status">Buscando ventas…</p>
        : currentResult.error ? <p className="web-error" role="alert">No se pudo consultar el historial. Volvé a buscar.</p>
        : !currentResult.sales.length ? <p role="status">{search.value ? "No se encontraron ventas." : "Todavía no hay ventas."}</p>
        : <ul className="sale-entries">{currentResult.sales.map((sale) => <li key={sale.id}>
          <SaleHistoryEntry sale={sale} open={(!search.value && sale.id === saleId) || (!!search.value && currentResult.sales.length === 1)}
            onReturn={realCatalog && returnState(sale) !== "void" && returning?.id !== sale.id
              ? (line) => setReturning({ id: sale.id, line }) : undefined}
            returnForm={returning?.id === sale.id ? <SaleReturn client={client} sale={sale} line={returning.line} ownerSlot={ownerSlot}
              onCancel={closeReturn} onDone={() => { closeReturn(); setSearch({ ...search }); onReturned(); }} /> : undefined} />
        </li>)}</ul>}
    </dialog>
  );
}
