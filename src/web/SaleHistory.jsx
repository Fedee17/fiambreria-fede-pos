import { useEffect, useRef, useState } from "react";
import { PAYMENT_METHOD_LABELS } from "../data/paymentLogic.js";
import { ownerName } from "../data/cashierOwners.js";
import { businessDateTime, formatMoney, formatQuantity } from "./checkoutModel.js";
import { saleNumber } from "./openSales.js";
import { pendingMilli, refundedCents, returnReasons, returnState } from "./returnModel.js";
import { SaleReturn } from "./SaleReturn.jsx";
import { getRealSaleHistory, getTestSaleHistory } from "./supabase.js";
import "./cashDialogs.css";

const stateLabels = { void: "Anulada", partial: "Devolución parcial" };

export function SaleHistoryEntry({ sale, children }) {
  const state = returnState(sale);
  return (
    <details className={state === "void" ? "sale-entry sale-entry-void" : "sale-entry"}>
      <summary>
        <span className="sale-entry-head">
          <strong className="sale-entry-number">{saleNumber({ number: sale.sale_number })}</strong>
          {state && <span className={state === "void" ? "cash-pill cash-pill-strong" : "cash-pill"}>{stateLabels[state]}</span>}
          <small>{businessDateTime.format(new Date(sale.created_at))} · {ownerName(sale.owner_slot) || "—"}
            {sale.reference && <> · {sale.reference}</>}</small>
        </span>
        <strong className="sale-entry-total">{formatMoney(sale.total_cents)}</strong>
      </summary>
      <div className="sale-entry-body">
        <h3>Productos</h3>
        <ul className="ticket-rows">
          {sale.items.map((item, index) => <li key={`${item.code}-${index}`}>
            <span>
              <strong>{item.name}</strong>
              {item.unit_type !== "variable" && <small>{formatQuantity(item.quantity_milli)} {item.unit_type === "kg" ? "kg" : "u."} · Precio {formatMoney(item.price_cents)}</small>}
              {item.discount_cents > 0 && <small className="ticket-promo">{item.promotion_name} · −{formatMoney(item.discount_cents)}</small>}
              {item.returned_milli > 0 && <span className="cash-pill">{pendingMilli(item) === 0 ? "Devuelto"
                : `Devuelto ${formatQuantity(item.returned_milli)} ${item.unit_type === "kg" ? "kg" : "u."}`}</span>}
            </span>
            <strong>{formatMoney(item.subtotal_cents)}</strong>
          </li>)}
        </ul>
        <h3>Pagos</h3>
        <ul className="ticket-rows">
          {sale.payments.map((pay) => <li key={pay.method}>
            <span>{PAYMENT_METHOD_LABELS[pay.method]}</span><strong>{formatMoney(pay.payable_cents)}</strong>
          </li>)}
        </ul>
        {sale.cash_received_cents != null && <p className="sale-entry-change">
          Recibido {formatMoney(sale.cash_received_cents)} · Vuelto {formatMoney(sale.change_cents)}</p>}
        {state && <>
          <h3>Devuelto <span className="sale-entry-refund">{formatMoney(refundedCents(sale))}</span></h3>
          <ul className="ticket-rows">
            {sale.returns.map((entry) => <li key={entry.id}>
              <span>{returnReasons[entry.reason]}
                <small>{businessDateTime.format(new Date(entry.created_at))} · {ownerName(entry.owner_slot)}</small></span>
              <strong>{formatMoney(entry.refund_cents)}</strong>
            </li>)}
          </ul>
        </>}
        {children}
      </div>
    </details>
  );
}

export function SaleHistory({ client, onClose, realCatalog, ownerSlot, onReturned }) {
  const dialog = useRef(null);
  const searchInput = useRef(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({ value: "" });
  const [result, setResult] = useState(null);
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

  return (
    <dialog className="web-card cashier-history-dialog" ref={dialog} onClose={onClose} aria-labelledby="sale-history-title">
      <header>
        <h2 id="sale-history-title">{realCatalog ? "Historial de ventas" : "Historial de ventas de prueba"}</h2>
        <button className="cash-dialog-close" type="button" onClick={() => dialog.current.close()}>Cerrar</button>
      </header>
      <form className="sale-history-search" onSubmit={(event) => { event.preventDefault(); setSearch({ value: query.trim() }); }}>
        <label>Número de venta
          <input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={36}
            placeholder={realCatalog ? "#0001" : "#0001 o TEST-PEDIDO"} ref={searchInput} />
        </label>
        <button className="web-primary" type="submit">Buscar</button>
      </form>
      {!currentResult ? <p role="status">Buscando ventas…</p>
        : currentResult.error ? <p className="web-error" role="alert">No se pudo consultar el historial. Volvé a buscar.</p>
        : !currentResult.sales.length ? <p role="status">{search.value ? "No se encontraron ventas." : "Todavía no hay ventas."}</p>
        : <ul className="sale-entries">{currentResult.sales.map((sale) => <li key={sale.id}>
          <SaleHistoryEntry sale={sale}>
            {realCatalog && returnState(sale) !== "void" && (returning === sale.id
              ? <SaleReturn client={client} sale={sale} ownerSlot={ownerSlot} onCancel={() => setReturning(null)}
                onDone={() => { setReturning(null); setSearch({ ...search }); onReturned(); }} />
              : <button type="button" className="web-quiet sale-entry-action" onClick={() => setReturning(sale.id)}>Anular venta o productos</button>)}
          </SaleHistoryEntry>
        </li>)}</ul>}
    </dialog>
  );
}
