import { useRef, useState } from "react";
import { formatMoney, formatQuantity, matchProducts, scanProduct } from "./checkoutModel.js";

const resultLimit = 12;

export function Catalog({ products, loading, error, disabled, onAdd, onRefresh, searchRef }) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const resultList = useRef(null);
  const matches = matchProducts(products, query);
  const selectedIndex = Math.min(activeIndex, resultLimit - 1, matches.length - 1);
  const activeResult = query.trim() && !loading && !error ? matches[selectedIndex] : null;

  function add(product) {
    onAdd(product);
    setQuery("");
    setActiveIndex(0);
    searchRef.current?.focus();
  }

  function submit(event) {
    event.preventDefault();
    const match = scanProduct(matches, query, selectedIndex);
    if (match) add(match);
  }

  function moveSelection(event) {
    if (!activeResult || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(selectedIndex + (event.key === "ArrowDown" ? 1 : -1), resultLimit - 1, matches.length - 1));
    setActiveIndex(next);
    resultList.current?.children[next]?.scrollIntoView({ block: "nearest" });
  }

  return (
    <section className="web-card" aria-labelledby="catalog-title">
      <div className="web-card-heading">
        <h2 id="catalog-title">Buscar productos</h2>
        <button type="button" className="web-quiet" onClick={onRefresh} disabled={loading || disabled}>Actualizar</button>
      </div>
      <form onSubmit={submit}>
        <label>Nombre, código o código de barras
          <input ref={searchRef} type="search" role="combobox" aria-autocomplete="list" aria-expanded={!!activeResult}
            aria-controls={activeResult ? "cashier-search-results" : undefined}
            aria-activedescendant={activeResult ? `cashier-product-${activeResult.id}` : undefined}
            value={query} onKeyDown={moveSelection} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
            autoComplete="off" placeholder="Escribí o escaneá un código" disabled={loading || disabled || !!error} />
        </label>
      </form>
      {loading ? <p className="web-muted" role="status">Buscando productos…</p>
        : error ? <p className="web-error" role="alert">{error}</p>
        : !matches.length ? <p className="web-muted" role="status">
          {query.trim() ? "Sin coincidencias. Probá con otro nombre o código." : "No hay productos de prueba disponibles para esta cuenta."}
        </p>
        : query.trim() && <ul className="web-products web-search-results" id="cashier-search-results"
          ref={resultList} role="listbox" aria-label="Resultados de búsqueda">
          {matches.slice(0, resultLimit).map((product) => (
            <li key={product.id} role="presentation">
              <button type="button" role="option" id={`cashier-product-${product.id}`} aria-selected={product.id === activeResult?.id}
                onClick={() => add(product)} disabled={disabled} tabIndex={-1}>
                <span>
                  <strong>{product.name}</strong>
                  <small>{product.code}{product.stock_milli == null ? "" : ` · Stock ${formatQuantity(product.stock_milli)}`}</small>
                </span>
                <span className="web-product-price">
                  <strong>{formatMoney(product.price_cents)}</strong>
                  <small>por {product.unit_type === "kg" ? "kg" : "unidad"}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>}
      {!loading && !error && query.trim() && matches.length > resultLimit && <p className="web-muted" role="status">
        Mostrando {resultLimit} de {matches.length}. Acotá la búsqueda para ver otros productos.
      </p>}
    </section>
  );
}
