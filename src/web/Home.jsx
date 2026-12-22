import { useEffect, useRef, useState } from "react";
import { ArrowRight, CashRegister, ClockCounterClockwise, Stack } from "@phosphor-icons/react";
import { ownerName } from "../data/cashierOwners.js";
import { formatMoney } from "./checkoutModel.js";
import { saleNumber, saleTime } from "./openSales.js";
import { SaleHistoryEntry } from "./SaleHistory.jsx";
import { getRealRestock, getRealSaleHistory } from "./supabase.js";
import { stockAmount } from "./stockModel.js";
import "./home.css";

const homeLimit = 5;

async function loadRecentSales(client, signal) {
  return (await getRealSaleHistory(client, "", signal)).slice(0, homeLimit);
}

function useHomeList(client, load, enabled = true) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    load(client, controller.signal).then(
      (items) => { if (!controller.signal.aborted) setResult({ attempt, items }); },
      () => { if (!controller.signal.aborted) setResult({ attempt, error: true }); },
    );
    return () => controller.abort();
  }, [client, load, enabled, attempt]);
  return { result: result?.attempt === attempt ? result : null, retry: () => retry((value) => value + 1) };
}

function HomeList({ result, retry, emptyMessage, errorMessage, children }) {
  if (!result) return <p className="web-muted" role="status">Cargando…</p>;
  if (result.error) return <>
    <p className="web-error" role="alert">{errorMessage}</p>
    <button className="web-quiet" type="button" onClick={retry}>Reintentar</button>
  </>;
  if (!result.items.length) return <p className="web-muted">{emptyMessage}</p>;
  return <ul className="web-history">{children(result.items)}</ul>;
}

function RestockPanel({ client, onOpenStock }) {
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    getRealRestock(client, offset, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResponse({ offset, attempt, data }); },
      () => { if (!controller.signal.aborted) setResponse({ offset, attempt, error: true }); },
    );
    return () => controller.abort();
  }, [client, offset, attempt]);

  const current = response?.offset === offset && response.attempt === attempt ? response : null;
  const data = current?.data;
  return <section className="web-card web-home-panel" aria-labelledby="home-restock-title">
    <h2 id="home-restock-title">Productos a reponer
      {data?.count > 0 && <span className="web-home-count web-home-count-alert">{data.count}</span>}</h2>
    {!current ? <p className="web-muted" role="status">Consultando existencias…</p>
      : current.error ? <>
        <p className="web-error" role="alert">No se pudo consultar la reposición.</p>
        <button type="button" className="web-quiet" onClick={() => setAttempt((value) => value + 1)}>Reintentar</button>
      </> : <>
        {data.products.length ? <ul className="web-home-list">{data.products.map((product) => (
          <li key={product.id}>
            <button className="web-home-row" type="button" onClick={() => onOpenStock(product.id)}>
              <span><strong>{product.name}</strong>
                <small>Mínimo {stockAmount(product.stock_min_milli, product.unit_type)}</small></span>
              <span className="web-home-shortage">
                {product.stock_milli <= 0 ? "Sin stock" : stockAmount(product.stock_milli, product.unit_type)}
              </span>
            </button>
          </li>
        ))}</ul> : <p className="web-muted">{offset ? "Sin más productos."
          : data.with_minimum === 0 ? "Sin mínimos configurados."
          : "Nada por debajo del mínimo."}</p>}
        {data.without_stock > 0 && <p className="web-muted">
          {data.without_stock === 1 ? "1 sin existencia cargada." : `${data.without_stock} sin existencia cargada.`}
        </p>}
        {(offset > 0 || data.count > homeLimit) && <div className="web-home-pager">
          <button type="button" className="web-quiet" disabled={!offset} onClick={() => setOffset(offset - homeLimit)}>Anterior</button>
          <button type="button" className="web-quiet" disabled={offset + homeLimit >= data.count}
            onClick={() => setOffset(offset + homeLimit)}>Siguiente</button>
        </div>}
      </>}
  </section>;
}

export function Home({
  client, drafts, activeId, totalFor, salesError, checkoutPending, canManage,
  onResume, onOpenCashier, onOpenHistory, onOpenStock,
}) {
  const heading = useRef(null);
  const recentSales = useHomeList(client, loadRecentSales);
  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <div className="web-home">
      <h1 ref={heading} tabIndex={-1}>Inicio</h1>
      <nav className="web-home-shortcuts" aria-label="Accesos rápidos">
        <button className="web-home-shortcut web-home-shortcut-main" type="button" onClick={onOpenCashier}>
          <CashRegister size={34} aria-hidden="true" /><strong>Ir a Caja</strong><ArrowRight size={26} aria-hidden="true" />
        </button>
        <button className="web-home-shortcut" type="button" onClick={onOpenHistory}>
          <ClockCounterClockwise size={28} aria-hidden="true" /><strong>Historial de ventas</strong>
        </button>
        {canManage && <button className="web-home-shortcut" type="button" onClick={() => onOpenStock()}>
          <Stack size={28} aria-hidden="true" /><strong>Stock</strong>
        </button>}
      </nav>
      <div className="web-home-grid">
        <section className="web-card web-home-panel" aria-labelledby="home-drafts-title">
          <h2 id="home-drafts-title">Ventas abiertas
            {!salesError && drafts.length > 0 && <span className="web-home-count">{drafts.length}</span>}</h2>
          {salesError ? <p className="web-error" role="alert">No se pudieron recuperar los borradores en este navegador.</p>
            : <>
              {checkoutPending && <p className="web-warning">Hay un cobro pendiente de verificar en Caja.</p>}
              {!drafts.length && <p className="web-muted">Sin ventas abiertas.</p>}
              <ul className="web-home-tags">
                {drafts.map((draft) => {
                  const total = totalFor(draft);
                  return (
                    <li key={draft.id}>
                      <button type="button" className="web-home-tag"
                        aria-label={`Retomar venta ${saleNumber(draft)}`} onClick={() => onResume(draft.id)}>
                        <span className="web-home-tag-body">
                          <strong>{saleNumber(draft)}{draft.id === activeId && <span className="web-home-current">Actual</span>}</strong>
                          <small>{ownerName(draft.ownerSlot)}{saleTime(draft) && ` · ${saleTime(draft)}`}</small>
                        </span>
                        <span className="web-home-tag-price">
                          {total == null ? "—" : formatMoney(total)}
                          <ArrowRight size={18} aria-hidden="true" />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>}
        </section>
        {canManage && <RestockPanel client={client} onOpenStock={onOpenStock} />}
        <section className="web-card web-home-panel web-home-recent" aria-labelledby="home-recent-title">
          <h2 id="home-recent-title">Ventas recientes</h2>
          <HomeList {...recentSales} emptyMessage="Todavía no hay ventas registradas."
            errorMessage="No se pudieron consultar las ventas recientes.">
            {(sales) => sales.map((sale) => <li key={sale.id}><SaleHistoryEntry sale={sale} /></li>)}
          </HomeList>
        </section>
      </div>
    </div>
  );
}
