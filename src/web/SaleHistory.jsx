import { useEffect, useRef, useState } from "react";
import { PAYMENT_METHOD_LABELS } from "../data/paymentLogic.js";
import { ownerName } from "../data/cashierOwners.js";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { saleNumber } from "./openSales.js";
import { getRealSaleHistory, getTestSaleHistory } from "./supabase.js";

const saleDate = new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short" });

export function SaleHistoryEntry({ sale }) {
  return (
    <details>
      <summary>
        <strong>{saleNumber({ number: sale.sale_number })} · {formatMoney(sale.total_cents)}</strong>
        <small>{saleDate.format(new Date(sale.created_at))} · {ownerName(sale.owner_slot) || "Sin dueño registrado"}
          {sale.reference && <> · {sale.reference}</>}</small>
      </summary>
      <h3>Productos</h3>
      <ul>
        {sale.items.map((item, index) => <li key={`${item.code}-${index}`}>
          <strong>{item.name}</strong>{item.unit_type !== "variable" && <> · {formatQuantity(item.quantity_milli)} {item.unit_type === "kg" ? "kg" : "u."}</>}
          <small>{item.code}{item.unit_type !== "variable" && <> · Precio {formatMoney(item.price_cents)}</>} · Importe {formatMoney(item.subtotal_cents)}</small>
        </li>)}
      </ul>
      <h3>Pagos</h3>
      <ul>
        {sale.payments.map((pay) => <li key={pay.method}>{PAYMENT_METHOD_LABELS[pay.method]} · {formatMoney(pay.payable_cents)}</li>)}
      </ul>
      {sale.cash_received_cents != null && <p>Recibido {formatMoney(sale.cash_received_cents)} · Vuelto {formatMoney(sale.change_cents)}</p>}
    </details>
  );
}

export function SaleHistory({ client, onClose, realCatalog }) {
  const dialog = useRef(null);
  const searchInput = useRef(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState({ value: "" });
  const [result, setResult] = useState(null);
  const currentResult = result?.search === search ? result : null;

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
        <button className="web-quiet" type="button" onClick={() => dialog.current.close()}>Cerrar</button>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); setSearch({ value: query.trim() }); }}>
        <label>Número de venta o referencia
          <input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={36}
            placeholder={realCatalog ? "#0001" : "#0001 o TEST-PEDIDO"} ref={searchInput} />
        </label>
        <button className="web-primary" type="submit">Buscar</button>
      </form>
      {!currentResult ? <p role="status">Buscando ventas…</p>
        : currentResult.error ? <p className="web-error" role="alert">No se pudo consultar el historial. Volvé a buscar.</p>
        : !currentResult.sales.length ? <p role="status">{search.value || realCatalog ? "No se encontraron ventas." : "Todavía no hay ventas de prueba."}</p>
        : <ul className="web-history">{currentResult.sales.map((sale) => <li key={sale.id}>
          <SaleHistoryEntry sale={sale} />
        </li>)}</ul>}
    </dialog>
  );
}
