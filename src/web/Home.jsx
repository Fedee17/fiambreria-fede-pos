import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "@phosphor-icons/react";
import { ownerName } from "../data/cashierOwners.js";
import { saleNumber, saleTime } from "./openSales.js";
import { SaleHistoryEntry } from "./SaleHistory.jsx";
import { productsToRestock, stockAmount } from "./stockModel.js";
import { getTestCatalog, getTestSaleHistory } from "./supabase.js";

const homeLimit = 5;

async function loadRecentSales(client, signal) {
  return (await getTestSaleHistory(client, "", signal)).slice(0, homeLimit);
}

async function loadRestock(client, signal) {
  const { products } = await getTestCatalog(client, signal);
  return productsToRestock(products);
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

export function Home({
  client, drafts, activeId, salesError, checkoutLocked, canManage,
  onResume, onOpenCashier, onOpenHistory, onOpenStock,
}) {
  const heading = useRef(null);
  const recentSales = useHomeList(client, loadRecentSales);
  const restock = useHomeList(client, loadRestock, canManage);
  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <div className="web-home">
      <div className="web-page-heading">
        <h1 ref={heading} tabIndex={-1}>Inicio</h1>
        <button className="web-primary" type="button" onClick={onOpenCashier}>Ir a Caja</button>
      </div>
      <div className="web-home-grid">
        <section className="web-card" aria-labelledby="home-drafts-title">
          <h2 id="home-drafts-title">Ventas abiertas</h2>
          {salesError ? <p className="web-error" role="alert">No se pudieron recuperar los borradores en este navegador.</p>
            : <>
              {checkoutLocked && <p className="web-warning">Hay un cobro pendiente de verificar en Caja.</p>}
              <ul className="web-history web-home-drafts">
                {drafts.map((draft) => (
                  <li key={draft.id}>
                    <button type="button" className="web-home-sale" disabled={checkoutLocked}
                      aria-label={`Retomar venta ${saleNumber(draft)}`} onClick={() => onResume(draft.id)}>
                      <span>
                        <strong>{saleNumber(draft)}{draft.id === activeId && <span className="web-home-current">Actual</span>}</strong>
                        <small>{ownerName(draft.ownerSlot)}{saleTime(draft) && ` · ${saleTime(draft)}`}</small>
                      </span>
                      <ArrowRight size={18} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </>}
        </section>
        {canManage && <section className="web-card" aria-labelledby="home-restock-title">
          <div className="web-home-card-heading">
            <h2 id="home-restock-title">Productos a reponer</h2>
            <button className="web-quiet" type="button" onClick={() => onOpenStock()}>Ver Stock</button>
          </div>
          <HomeList {...restock} emptyMessage="No hay productos en el mínimo o por debajo."
            errorMessage="No se pudo consultar qué productos hay que reponer.">
            {(products) => products.map((product) => (
              <li key={product.id}>
                <button type="button" className="web-home-sale web-home-stock"
                  onClick={() => onOpenStock(product.id)}>
                  <span><strong>{product.name}</strong><small>{product.code}</small></span>
                  <span><strong>{stockAmount(product.stock_milli, product.unit_type)}</strong>
                    <small>Mínimo {stockAmount(product.stock_min_milli, product.unit_type)}</small></span>
                  <ArrowRight size={18} aria-hidden="true" />
                </button>
              </li>
            ))}
          </HomeList>
        </section>}
        <section className="web-card" aria-labelledby="home-recent-title">
          <div className="web-home-card-heading">
            <h2 id="home-recent-title">Ventas recientes</h2>
            <button className="web-quiet" type="button" onClick={onOpenHistory}>Ver historial</button>
          </div>
          <HomeList {...recentSales} emptyMessage="Todavía no hay ventas de prueba."
            errorMessage="No se pudieron consultar las ventas recientes.">
            {(sales) => sales.map((sale) => <li key={sale.id}><SaleHistoryEntry sale={sale} /></li>)}
          </HomeList>
        </section>
      </div>
    </div>
  );
}
