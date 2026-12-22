import { useEffect, useMemo, useRef, useState } from "react";
import { exactScanProduct, inferScaleQuantity, matchProducts, parseVariableAmount, scanProduct } from "./checkoutModel.js";
import { readScaleLabel, scaleProduct } from "./scaleLabel.js";
import { ProductShelf } from "./ProductShelf.jsx";
import { shelfProducts } from "./shelfModel.js";
import { TicketInputForm } from "./TicketInputForm.jsx";
import { useBarcodeReader } from "./useBarcodeReader.js";

const retailBarcode = /^(?:\d{8}|\d{12,14})$/;

export function Catalog({ products, loading, updating, error, updateError, disabled, readerActive, onAdd, onAddScale, onAddVariable, onRestoreQuantity, draftId, onRefresh, searchRef, realCatalog, sold }) {
  const [query, setQuery] = useState("");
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
  const shelf = useMemo(() => shelfProducts(products, sold), [products, sold]);
  // One list: the whole catalog, and only what matches as soon as something is typed.
  const matches = matchProducts(shelf, query);
  const selectedIndex = Math.min(activeIndex, matches.length - 1);
  const canRead = readerActive && !disabled && !error && !label && !variable;
  const canSearch = canRead && !loading;
  const activeResult = canSearch ? matches[selectedIndex] : null;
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
    setActiveIndex(-1);
    setManualSelection(false);
    setMissingScan("");
    setRechecked(false);
  }

  function add(product) {
    if (product.unit_type === "variable") setVariable(product);
    else onAdd(product);
    clearSearch();
    setScanError("");
    if (product.unit_type !== "variable") searchRef.current?.focus();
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
    searchRef.current?.focus();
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
    if (!canSearch) return;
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
    searchRef.current?.focus();
  }

  function closeVariable() {
    setVariable(null);
    searchRef.current?.focus();
  }

  function moveSelection(event) {
    if (event.key === "Escape" && (query || activeResult)) {
      event.preventDefault();
      clearSearch();
      return;
    }
    if (!canSearch || !matches.length || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(selectedIndex + (event.key === "ArrowDown" ? 1 : -1), matches.length - 1));
    setActiveIndex(next);
    setManualSelection(true);
    resultList.current?.children[next]?.scrollIntoView({ block: "nearest" });
  }

  return (
    <>
    <section className="cashier-search" aria-label="Buscar productos">
      <form className="cashier-scan-form" onSubmit={submit}>
        <input ref={searchRef} type="search" role="combobox" aria-autocomplete="list" aria-expanded={canSearch && matches.length > 0}
          aria-label="Nombre o código de barras"
          aria-controls="cashier-search-results"
          aria-activedescendant={activeResult ? `cashier-product-${activeResult.id}` : undefined}
          value={query} onKeyDown={moveSelection} onChange={(event) => {
            setQuery(event.target.value);
            if (!event.target.value.trim() || matches.length) setRechecked(false);
            setScale(null);
            setVariable(null);
            setScanError("");
            setActiveIndex(event.target.value.trim() ? 0 : -1);
            setManualSelection(false);
            setMissingScan("");
            resultList.current?.scrollTo(0, 0);
          }}
          autoComplete="off" placeholder="Nombre o código de barras" disabled={loading || disabled || !!error} />
      </form>
      {scanError && <p className="web-error" role="alert">{scanError}</p>}
      {missingScan && <button type="button" className="web-quiet" disabled={!canSearch || updating} onClick={() => {
        setQuery(missingScan);
        setMissingScan("");
        setScanError("");
        setRechecked(true);
        searchRef.current?.focus();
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
    {!loading && !error && <ProductShelf products={matches} filtering={!!query.trim()} activeId={activeResult?.id} listRef={resultList}
      disabled={!canSearch} onAdd={add} />}
    </>
  );
}
