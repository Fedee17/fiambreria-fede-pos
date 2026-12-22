import { useEffect, useRef, useState } from "react";
import { Barcode, CaretRight } from "@phosphor-icons/react";
import { exactScanProduct, formatMoney, formatQuantity, inferScaleQuantity, matchProducts, parseVariableAmount, scanProduct } from "./checkoutModel.js";
import { readScaleLabel, scaleProduct } from "./scaleLabel.js";
import { ProductShelf } from "./ProductShelf.jsx";
import { TicketInputForm } from "./TicketInputForm.jsx";
import { useBarcodeReader } from "./useBarcodeReader.js";

const resultLimit = 12;
const retailBarcode = /^(?:\d{8}|\d{12,14})$/;

// Caja puts the cursor back in the search after a sale without covering the shelf with the list;
// a click, Tab or typing still opens it.
export function focusSearch(searchRef) {
  searchRef.quiet = true;
  try {
    searchRef.current?.focus();
  } finally {
    searchRef.quiet = false;
  }
}

function SearchResults({ matches, activeId, listRef, disabled, onSelect }) {
  const visibleProducts = matches.slice(0, resultLimit);
  const count = matches.length;
  const label = count === 1 ? "1 coincidencia" : `${count} coincidencias`;

  return (
    <div className="cashier-results">
      <div className="cashier-results-heading">
        <strong>Resultados</strong>
        <span role="status">{count > resultLimit ? `${visibleProducts.length} de ${label}` : label}</span>
      </div>
      <ul className="web-products web-search-results" id="cashier-search-results" ref={listRef}
        role="listbox" aria-label="Resultados de búsqueda">
        {visibleProducts.map((product) => (
          <li key={product.id} role="presentation">
            <button type="button" role="option" id={`cashier-product-${product.id}`} aria-selected={product.id === activeId}
              onMouseDown={(event) => event.preventDefault()} onClick={() => onSelect(product)} disabled={disabled} tabIndex={-1}>
              <span>
                <strong>{product.name}</strong>
                {product.stock_milli != null && <small>Stock {formatQuantity(product.stock_milli)}</small>}
              </span>
              {product.unit_type === "variable" ? <span className="web-product-price">Importe variable</span> : <span className="web-product-price">
                <strong>{formatMoney(product.price_cents)}</strong>
                <small>por {product.unit_type === "kg" ? "kg" : "unidad"}</small>
              </span>}
              <CaretRight size={16} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Catalog({ products, loading, updating, error, updateError, disabled, readerActive, onAdd, onAddScale, onAddVariable, onRestoreQuantity, draftId, onRefresh, searchRef, realCatalog }) {
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [rechecked, setRechecked] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [manualSelection, setManualSelection] = useState(false);
  const [missingScan, setMissingScan] = useState("");
  const [scale, setScale] = useState(null);
  const [variable, setVariable] = useState(null);
  const [scanError, setScanError] = useState("");
  // Codes read while the catalog loads, or on top of a quantity, wait here for the next render.
  const [scans, setScans] = useState([]);
  const label = scale?.draftId === draftId ? scale : null;
  const resultList = useRef(null);
  const matches = matchProducts(products, query);
  const selectedIndex = Math.min(activeIndex, resultLimit - 1, matches.length - 1);
  const canRead = readerActive && !disabled && !error && !label && !variable;
  const canSearch = canRead && !loading;
  const expanded = searchOpen && canSearch && matches.length > 0;
  const activeResult = expanded ? matches[selectedIndex] : null;
  const missing = !!query.trim() && matches.length === 0 && !scanError;
  const shouldRecheck = missing && !rechecked && readerActive && !disabled && !loading && !updating && !error;

  useEffect(() => {
    if (!shouldRecheck) return;
    const timer = window.setTimeout(() => {
      setRechecked(true);
      void onRefresh({ background: true });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [query, shouldRecheck, onRefresh]);

  function clearSearch() {
    setQuery("");
    setSearchOpen(false);
    setActiveIndex(-1);
    setManualSelection(false);
    setMissingScan("");
    setRechecked(false);
  }

  function focusWithSearchClosed() {
    searchRef.current?.focus();
    setSearchOpen(false);
  }

  function add(product) {
    if (product.unit_type === "variable") setVariable(product);
    else onAdd(product);
    clearSearch();
    setScanError("");
    if (product.unit_type !== "variable") focusWithSearchClosed();
  }

  function addCode(code) {
    const exact = exactScanProduct(products, code);
    if (exact) {
      add(exact);
      return true;
    }
    try {
      const result = readScaleLabel(code);
      if (result) {
        const product = scaleProduct(products, result.plu);
        clearSearch();
        setScanError("");
        const weight = inferScaleQuantity(product, result.amountCents);
        if (weight) {
          onAddScale(product, weight, result.amountCents);
          closeLabel();
        } else {
          setScale({ ...result, product, draftId });
        }
        return true;
      }
    } catch (failure) {
      setScanError(failure.message);
      setSearchOpen(false);
      return true;
    }
    return false;
  }

  function readCode(code, inSearch) {
    if (addCode(code)) return true;
    if (inSearch && !retailBarcode.test(code)) return false;
    clearSearch();
    setMissingScan(code);
    setScanError(`Código ${code} no encontrado.`);
    focusWithSearchClosed();
    return true;
  }

  useBarcodeReader({
    enabled: canRead,
    searchRef,
    onRead: (code, { inSearch, quantity }) => {
      if (!loading && !quantity) return readCode(code, inSearch);
      if (quantity) onRestoreQuantity(quantity.id, quantity.text);
      setScans((waiting) => [...waiting, code]);
      return true;
    },
  });

  // One per render: each code is added on top of the ticket the previous one left.
  useEffect(() => {
    if (!canSearch || !scans.length) return;
    setScans(scans.slice(1));
    readCode(scans[0], false);
  }, [canSearch, scans]);

  function submit(event) {
    event.preventDefault();
    if (!canSearch || !searchOpen) return;
    if (manualSelection && activeResult) {
      add(activeResult);
      return;
    }
    if (addCode(query)) return;
    const match = query.trim() ? scanProduct(matches, query, selectedIndex) : activeResult;
    if (match) add(match);
  }

  function closeLabel() {
    setScale(null);
    focusWithSearchClosed();
  }

  function closeVariable() {
    setVariable(null);
    focusWithSearchClosed();
  }

  function moveSelection(event) {
    if (event.key === "Escape" && searchOpen) {
      event.preventDefault();
      setSearchOpen(false);
      return;
    }
    if (!canSearch || !matches.length || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const next = expanded
      ? Math.max(0, Math.min(selectedIndex + (event.key === "ArrowDown" ? 1 : -1), resultLimit - 1, matches.length - 1))
      : 0;
    setSearchOpen(true);
    setActiveIndex(next);
    setManualSelection(true);
    resultList.current?.children[next]?.scrollIntoView({ block: "nearest" });
  }

  return (
    <>
    <section className="cashier-search" aria-label="Buscar productos" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setSearchOpen(false);
    }}>
      <div className="cashier-search-control">
        <form className="cashier-scan-form" onSubmit={submit}>
          <Barcode size={34} aria-hidden="true" />
          <input ref={searchRef} type="search" role="combobox" aria-autocomplete="list" aria-expanded={expanded}
            aria-label="Nombre o código de barras"
            aria-controls={expanded ? "cashier-search-results" : undefined}
            aria-activedescendant={activeResult ? `cashier-product-${activeResult.id}` : undefined}
            value={query} onFocus={() => { if (!searchRef.quiet) setSearchOpen(true); }} onClick={() => setSearchOpen(true)}
            onKeyDown={moveSelection} onChange={(event) => {
              setQuery(event.target.value);
              setSearchOpen(true);
              if (!event.target.value.trim() || matches.length) setRechecked(false);
              setScale(null);
              setVariable(null);
              setScanError("");
              setActiveIndex(event.target.value.trim() ? 0 : -1);
              setManualSelection(false);
              setMissingScan("");
            }}
            autoComplete="off" placeholder="Nombre o código de barras" disabled={loading || disabled || !!error} />
        </form>
        {expanded && <SearchResults matches={matches} activeId={activeResult?.id}
          listRef={resultList} disabled={disabled} onSelect={add} />}
      </div>
      {scanError && <p className="web-error" role="alert">{scanError}</p>}
      {missingScan && <button type="button" className="web-quiet" disabled={!canSearch || updating} onClick={() => {
        setQuery(missingScan);
        setMissingScan("");
        setScanError("");
        setRechecked(true);
        searchRef.current?.focus();
        setSearchOpen(true);
        void onRefresh({ background: true });
      }}>Actualizar y buscar este código</button>}
      {variable && <TicketInputForm product={variable} label="Importe en pesos" title="Ingresar importe"
        cancelLabel="Cancelar" disabled={disabled || loading || !!error} onCancel={closeVariable}
        onConfirm={(value) => {
          onAddVariable(variable, parseVariableAmount(value));
          closeVariable();
        }} />}
      {label && <TicketInputForm key={label.draftId} {...label} disabled={disabled || loading || !!error}
        onCancel={closeLabel} onConfirm={(weight) => {
          const product = scaleProduct(products, label.plu);
          if (product.id !== label.product.id) throw new Error("Cambió el producto asociado. Cancelá y escaneá de nuevo.");
          onAddScale(product, weight, label.amountCents);
          closeLabel();
        }} />}
      {loading ? <p className="web-muted" role="status">Buscando productos…</p>
        : error ? <div className="cashier-search-error">
          <p className="web-error" role="alert">{error}</p>
          <button type="button" className="web-quiet" onClick={() => onRefresh()} disabled={disabled}>Actualizar</button>
        </div>
        : missing ? <p className="web-muted" role="status">
          {shouldRecheck || updating ? "Buscando productos…"
            : updateError || "Sin coincidencias. Probá con otro nombre o código."}
        </p>
        : !matches.length && !scanError && <p className="web-muted" role="status">{realCatalog
          ? "No hay productos activos con precio de venta."
          : "No hay productos de prueba disponibles para esta cuenta."}</p>}
    </section>
    {!loading && !error && <ProductShelf products={products} disabled={!canSearch} onAdd={add} />}
    </>
  );
}
