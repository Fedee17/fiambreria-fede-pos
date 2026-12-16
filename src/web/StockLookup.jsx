import { useEffect, useRef, useState } from "react";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { findRealProductByBarcode } from "./supabase.js";
import { useBarcodeReader } from "./useBarcodeReader.js";

export function StockLookup({ client, onCreate, onOpenReceipts }) {
  const [barcode, setBarcode] = useState("");
  const [result, setResult] = useState(null);
  const search = useRef(null);
  const request = useRef(null);

  useEffect(() => () => request.current?.abort(), []);

  async function lookup(value) {
    const code = value.trim();
    if (!code) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBarcode(code);
    setResult({ code, loading: true });
    try {
      const product = await findRealProductByBarcode(client, code, controller.signal);
      if (!controller.signal.aborted) {
        setResult({ code, product });
        setBarcode("");
      }
    } catch {
      if (!controller.signal.aborted) setResult({ code, error: true });
    }
  }

  useBarcodeReader({
    enabled: true,
    searchRef: search,
    onRead(code) {
      void lookup(code);
      return true;
    },
  });

  const product = result?.product;
  const amount = (milli) => milli == null ? "Sin configurar"
    : `${formatQuantity(milli)} ${product.unit_type === "kg" ? "kg" : "un."}`;

  return (
    <section aria-labelledby="stock-lookup-title">
      <div className="web-page-heading">
        <h1 id="stock-lookup-title">Stock</h1>
        <button type="button" className="web-primary" onClick={() => onCreate("")}>Nuevo producto</button>
      </div>
      <div className="web-card web-stock-lookup">
        <form className="web-card-heading" onSubmit={(event) => {
          event.preventDefault();
          void lookup(barcode);
        }}>
          <label>Código de barras
            <input ref={search} type="search" autoFocus autoComplete="off" maxLength={80}
              value={barcode} placeholder="Escaneá o escribí el código" onChange={(event) => {
                request.current?.abort();
                setBarcode(event.target.value);
                setResult(null);
              }} />
          </label>
          <button type="submit" className="web-quiet" disabled={!barcode.trim()}>Buscar</button>
        </form>
        {result?.loading && <p className="web-muted" role="status">Buscando…</p>}
        {result?.error && <p className="web-error" role="alert">No se pudo consultar el catálogo. Volvé a buscar.</p>}
        {result && !result.loading && !result.error && !product && <div>
          <p className="web-muted" role="status">No hay un producto registrado con el código {result.code}.</p>
          <button type="button" className="web-primary" onClick={() => onCreate(result.code)}>Crear con este código</button>
        </div>}
        {product && <section className="web-stock-product" aria-labelledby="stock-found-title">
          <h2 id="stock-found-title">{product.name}</h2>
          <p role="status">Código interno {product.code} · {product.active ? "Activo en Caja" : "Inactivo en Caja"}</p>
          <dl className="web-summary">
            <div><dt>Código de barras</dt><dd>{product.barcode}</dd></div>
            <div><dt>Precio de venta</dt><dd>{product.price_cents > 0 ? formatMoney(product.price_cents) : "Sin precio"}</dd></div>
            <div><dt>Existencia</dt><dd>{amount(product.stock_milli)}</dd></div>
            <div><dt>Stock mínimo</dt><dd>{amount(product.stock_min_milli)}</dd></div>
          </dl>
        </section>}
      </div>
      <div className="web-manage-actions web-stock-receipt-actions">
        <button type="button" className="web-quiet" onClick={onOpenReceipts}>Ingresar mercadería</button>
      </div>
    </section>
  );
}
