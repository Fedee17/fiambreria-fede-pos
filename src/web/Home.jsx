import { useCallback, useEffect, useRef, useState } from "react";
import { ownerName } from "../data/cashierOwners.js";
import { businessDateTime, formatMoney } from "./checkoutModel.js";
import { saleNumber, saleTime } from "./openSales.js";
import { returnState } from "./returnModel.js";
import { getRealRestock, getRealSaleHistory } from "./supabase.js";
import { stockAmount } from "./stockModel.js";
import "./home.css";

const pageSize = 5;
const saleStates = { void: "Anulada", partial: "Devolución parcial" };

// The last answer stays on screen while another page loads, so the rows and the focus do not jump.
function useQuery(load) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ data }); },
      () => { if (!controller.signal.aborted) setResult({ error: true }); },
    );
    return () => controller.abort();
  }, [load, attempt]);
  return { ...result, retry: () => { setResult(null); setAttempt((value) => value + 1); } };
}

function LoadError({ message, retry }) {
  return <div className="web-home-error">
    <p className="web-error" role="alert">{message}</p>
    <button className="web-quiet" type="button" onClick={retry}>Reintentar</button>
  </div>;
}

function OpenSales({ drafts, activeId, totalFor, salesError, checkoutPending, onResume, onOpenCashier }) {
  if (salesError) return <p className="web-error" role="alert">No se pudieron recuperar los borradores en este navegador.</p>;
  return <>
    {checkoutPending && <button className="web-warning web-home-pending" type="button" onClick={onOpenCashier}>
      Hay un cobro pendiente de verificar en Caja.</button>}
    {drafts.length > 0 && <section aria-labelledby="home-drafts-title">
      <h2 id="home-drafts-title">Ventas abiertas <span className="web-home-count">{drafts.length}</span></h2>
      <ul className="web-home-list">{drafts.map((draft) => {
        const total = totalFor(draft);
        return <li key={draft.id}>
          <button className="web-home-row" type="button" onClick={() => onResume(draft.id)}>
            <span><strong>{saleNumber(draft)}</strong>{" "}
              <small>{ownerName(draft.ownerSlot)}{saleTime(draft) && ` · ${saleTime(draft)}`}
                {draft.id === activeId && " · Actual"}</small></span>
            <strong className="web-home-amount">{total == null ? "—" : formatMoney(total)}</strong>
          </button>
        </li>;
      })}</ul>
    </section>}
  </>;
}

function Restock({ client, onOpenStock }) {
  const [offset, setOffset] = useState(0);
  const load = useCallback((signal) => getRealRestock(client, offset, signal), [client, offset]);
  const { data, error, retry } = useQuery(load);

  if (error) return <LoadError message="No se pudo consultar la reposición." retry={retry} />;
  if (!data) return <p className="web-muted" role="status">Consultando existencias…</p>;
  const withoutStock = data.without_stock > 0
    && (data.without_stock === 1 ? "1 sin existencia cargada." : `${data.without_stock} sin existencia cargada.`);
  if (!data.count) return <p className="web-muted">
    {data.with_minimum === 0 ? "Sin mínimos configurados." : "Nada por debajo del mínimo."} {withoutStock}</p>;

  return <section aria-labelledby="home-restock-title">
    <h2 id="home-restock-title">Productos a reponer <span className="web-home-count">{data.count}</span></h2>
    {data.products.length ? <ul className="web-home-list">{data.products.map((product) => <li key={product.id}>
      <button className="web-home-row" type="button" onClick={() => onOpenStock(product.id)}>
        <span>{product.name}</span>
        <span className="web-home-shortage">
          <strong>{product.stock_milli <= 0 ? "Sin stock" : stockAmount(product.stock_milli, product.unit_type)}</strong>{" "}
          <small>Mínimo {stockAmount(product.stock_min_milli, product.unit_type)}</small>
        </span>
      </button>
    </li>)}</ul> : <p className="web-muted">Sin más productos.</p>}
    <div className="web-home-foot">
      {withoutStock && <p className="web-muted">{withoutStock}</p>}
      {(offset > 0 || data.count > pageSize) && <div className="web-home-pager">
        <button type="button" className="web-quiet" disabled={!offset} onClick={() => setOffset(offset - pageSize)}>Anterior</button>
        <button type="button" className="web-quiet" disabled={offset + pageSize >= data.count}
          onClick={() => setOffset(offset + pageSize)}>Siguiente</button>
      </div>}
    </div>
  </section>;
}

function RecentSales({ client, onOpenHistory }) {
  const load = useCallback((signal) => getRealSaleHistory(client, "", signal), [client]);
  const { data, error, retry } = useQuery(load);

  return <section aria-labelledby="home-recent-title">
    <header>
      <h2 id="home-recent-title">Ventas recientes</h2>
      <button className="web-home-link" type="button" onClick={() => onOpenHistory()}>Historial de ventas</button>
    </header>
    {error ? <LoadError message="No se pudieron consultar las ventas recientes." retry={retry} />
      : !data ? <p className="web-muted" role="status">Cargando…</p>
      : !data.length ? <p className="web-muted">Todavía no hay ventas registradas.</p>
      : <ul className="web-home-list">{data.slice(0, pageSize).map((sale) => {
        const state = returnState(sale);
        return <li key={sale.id}>
          <button className="web-home-row web-home-sale" type="button" data-state={state} onClick={() => onOpenHistory(sale.id)}>
            <span>
              <span className="web-home-items">{sale.items.map((item) => item.name).join(", ")}</span>
              <small>{saleNumber({ number: sale.sale_number })} · {businessDateTime.format(new Date(sale.created_at))} · {ownerName(sale.owner_slot) || "—"}
                {state && ` · ${saleStates[state]}`}</small>
            </span>
            <strong className="web-home-amount">{formatMoney(sale.total_cents)}</strong>
          </button>
        </li>;
      })}</ul>}
  </section>;
}

export function Home({
  client, drafts, activeId, totalFor, salesError, checkoutPending, canManage,
  salesVersion, onResume, onOpenCashier, onOpenHistory, onOpenStock,
}) {
  const heading = useRef(null);
  // Not on a row: a barcode scan ends in Enter and would open it.
  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <div className="web-home">
      <h1 ref={heading} tabIndex={-1}>Inicio</h1>
      {(salesError || checkoutPending || drafts.length > 0 || canManage) && <div className="web-home-column">
        <OpenSales drafts={drafts} activeId={activeId} totalFor={totalFor} salesError={salesError}
          checkoutPending={checkoutPending} onResume={onResume} onOpenCashier={onOpenCashier} />
        {canManage && <Restock client={client} onOpenStock={onOpenStock} />}
      </div>}
      <div className="web-home-column"><RecentSales key={salesVersion} client={client} onOpenHistory={onOpenHistory} /></div>
    </div>
  );
}
