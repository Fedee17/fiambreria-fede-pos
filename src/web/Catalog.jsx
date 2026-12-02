import { useState } from "react";
import { formatMoney, formatQuantity, matchProducts, scanProduct } from "./checkoutModel.js";

const resultLimit = 12;

export function Catalog({ products, loading, error, disabled, onAdd, onRefresh, searchRef }) {
  const [query, setQuery] = useState("");
  const matches = matchProducts(products, query);

  function add(product) {
    onAdd(product);
    setQuery("");
    searchRef.current?.focus();
  }

  function submit(event) {
    event.preventDefault();
    const match = scanProduct(matches, query);
    if (match) add(match);
  }

  return (
    <section className="web-card" aria-labelledby="catalog-title">
      <div className="web-card-heading">
        <h2 id="catalog-title">Buscar productos</h2>
        <button type="button" className="web-quiet" onClick={onRefresh} disabled={loading || disabled}>Actualizar</button>
      </div>
      <form onSubmit={submit}>
        <label>Nombre, código o código de barras
          <input ref={searchRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            autoComplete="off" placeholder="Escribí o escaneá un código" disabled={loading || disabled || !!error} />
        </label>
      </form>
      {loading ? <p className="web-muted" role="status">Buscando productos…</p>
        : error ? <p className="web-error" role="alert">{error}</p>
        : !matches.length ? <p className="web-muted" role="status">
          {query.trim() ? "Sin coincidencias. Probá con otro nombre o código." : "No hay productos de prueba disponibles para esta cuenta."}
        </p>
        : query.trim() && <ul className="web-products web-search-results" aria-label="Resultados de búsqueda">
          {matches.slice(0, resultLimit).map((product) => (
            <li key={product.id}>
              <button type="button" onClick={() => add(product)} disabled={disabled}>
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
