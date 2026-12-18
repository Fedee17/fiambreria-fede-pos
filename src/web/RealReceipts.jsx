import { useEffect, useId, useState } from "react";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { ReceiptProductEditor } from "./RealProducts.jsx";
import { buildReceiptRequest, calculateReceiptLine, isNewSupplier, productsToActivate, receiptDocumentTypes, receiptLineDraft } from "./receiptModel.js";
import { getRealProductDetails, getRealProducts, saveRealProductPrice } from "./supabase.js";
import { usePendingOperation } from "./usePendingOperation.js";

const messages = {
  22023: "Revisá el proveedor, la fecha, el comprobante y las cantidades.",
  22007: "La fecha de recepción no es válida.",
  22008: "La fecha de recepción no es válida.",
  23505: "Hay un comprobante repetido o ya registrado para este proveedor.",
  42501: "Tu cuenta no tiene permiso para registrar recepciones.",
  P1102: "Un producto ya no está disponible. Revisá los renglones.",
  P1401: "Esta recepción ya se registró con otros datos.",
  P1402: "Confirmá el conteo inicial de cada artículo sin stock configurado.",
  P1403: "Ese comprobante figura en otro proveedor.",
  P1404: "Completá la ganancia sobre costo de cada producto.",
  P1405: "El total del comprobante no coincide con la suma de los productos.",
};

const stockLabel = (amount, unit) => amount == null ? "Sin configurar"
  : `${formatQuantity(amount)} ${unit === "kg" ? "kg" : "un."}`;

function ReceiptHistory({ receipts }) {
  if (receipts === null) return <p role="status" className="web-muted">Cargando recepciones…</p>;
  if (!receipts.length) return <p className="web-muted">Todavía no hay recepciones registradas.</p>;
  return <ul className="web-history">{receipts.map((receipt) => (
    <li key={receipt.id}>
      <details>
        <summary><strong>{receipt.supplier}</strong> · {receipt.received_on}
          <small>{receipt.document_type && `${receiptDocumentTypes[receipt.document_type]} `}{receipt.documents.join(", ")}{receipt.declared_total_cents != null && ` · ${formatMoney(receipt.declared_total_cents)}`}</small>
        </summary>
        <ul>{receipt.items.map((item) => <li key={item.product_id}>
          <strong>{item.product_name}</strong>
          <small>Ingreso: {stockLabel(item.quantity_milli, item.unit_type)} · {stockLabel(item.before_milli, item.unit_type)} → {stockLabel(item.after_milli, item.unit_type)}</small>
          {item.price_after_cents != null && <small>Precio: {formatMoney(item.price_before_cents ?? 0)} → {formatMoney(item.price_after_cents)}</small>}
        </li>)}</ul>
      </details>
    </li>
  ))}</ul>;
}

// A search that looks like a scanned barcode prefills that field; anything else is the name.
// It has no price yet: it starts inactive and the receipt activates it once it has one.
const newProductFields = (query, supplier) => ({
  active: false,
  ...(/^[0-9]{6,14}$/.test(query) ? { barcode: query } : { name: query }),
  usual_supplier: supplier.trim(),
});

export function RealReceipts({ client, userId, visible }) {
  const suppliersId = useId();
  const [catalog, setCatalog] = useState(null);
  const [creating, setCreating] = useState(null);
  const [createdIds, setCreatedIds] = useState([]);
  const [supplier, setSupplier] = useState("");
  const [date, setDate] = useState(() => {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  });
  const [documentType, setDocumentType] = useState("invoice");
  const [documentNumber, setDocumentNumber] = useState("");
  const [total, setTotal] = useState("");
  const [otherSupplier, setOtherSupplier] = useState(false);
  const [askOtherSupplier, setAskOtherSupplier] = useState(false);
  const [query, setQuery] = useState("");
  const [addOnResults, setAddOnResults] = useState(false);
  const [matches, setMatches] = useState(null);
  const [searchError, setSearchError] = useState(false);
  const [lines, setLines] = useState([]);
  const [validation, setValidation] = useState("");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState(null);
  const [historyError, setHistoryError] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!visible) return;
    const control = new AbortController();
    const load = async () => {
      try {
        const { data, error } = await client.rpc("pos_real_receipts_recent").abortSignal(control.signal);
        if (error) throw error;
        if (!control.signal.aborted) {
          setHistory(data);
          setHistoryError(false);
        }
      } catch {
        if (!control.signal.aborted) setHistoryError(true);
      }
    };
    void load();
    return () => control.abort();
  }, [client, refresh, visible]);

  // Known suppliers and rubros, to suggest them and to tell a new supplier apart.
  useEffect(() => {
    if (!visible) return;
    const control = new AbortController();
    getRealProducts(client, "", 0, control.signal).then(
      (page) => { if (!control.signal.aborted) setCatalog({ suppliers: page.suppliers ?? [], categories: page.categories ?? [] }); },
      () => {},
    );
    return () => control.abort();
  }, [client, refresh, visible]);

  const knownSuppliers = catalog?.suppliers ?? [];
  const newSupplier = catalog !== null && isNewSupplier(supplier, knownSuppliers);

  useEffect(() => {
    if (!visible || !query.trim()) return;
    const control = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const page = await getRealProducts(client, query.trim(), 0, control.signal);
        if (!control.signal.aborted) setMatches(page.products.filter((product) => product.unit_type !== "variable"));
      } catch {
        if (!control.signal.aborted) setSearchError(true);
      }
    }, 180);
    return () => { clearTimeout(timer); control.abort(); };
  }, [client, query, visible]);

  // A scanner sends Enter before the search answers: add the product once the results arrive.
  useEffect(() => {
    if (!addOnResults || matches === null) return;
    setAddOnResults(false);
    addSearchMatch();
  }, [addOnResults, matches]);

  function addSearchMatch() {
    const term = query.trim();
    const available = (matches ?? []).filter((product) => !lines.some((line) => line.product.id === product.id));
    const match = available.find((product) => product.barcode === term) ?? (available.length === 1 ? available[0] : null);
    if (match) addProduct(match);
  }

  const operation = usePendingOperation({
    key: `pos-real-receipt:${client.supabaseUrl}:${userId}`,
    // Kept after closing the tab, so an unverified receipt is retried instead of forgotten.
    storage: () => localStorage,
    send: ({ p_request_id, p_form }) => client.rpc("pos_confirm_real_receipt", { p_id: p_request_id, p_form }),
    messages,
    uncertainMessage: "No se pudo verificar la recepción. Reintentá la misma operación.",
    onSuccess(result) {
      const registered = `Recepción de ${result.supplier} registrada. ${result.items.length === 1 ? "Se actualizó 1 producto." : `Se actualizaron ${result.items.length} productos.`}`;
      setNotice(registered);
      void activateCreated(productsToActivate(result.items, createdIds), registered);
      setCreatedIds([]);
      setLines([]);
      setSupplier("");
      setDocumentNumber("");
      setDocumentType("invoice");
      setTotal("");
      setOtherSupplier(false);
      setAskOtherSupplier(false);
      setRefresh((previous) => previous + 1);
    },
    onRejected(code) {
      if (code === "P1403") setAskOtherSupplier(true);
    },
  });

  function addProduct(product, line = receiptLineDraft(product)) {
    setLines((current) => [...current, line]);
    setQuery("");
    setMatches(null);
    setValidation("");
  }

  // The receipt is already registered: a failure here only leaves the product inactive.
  async function activateCreated(ids, registered) {
    const failed = [];
    for (const id of ids) {
      try {
        const product = await getRealProductDetails(client, id);
        if (!product || product.active) continue;
        const { error } = await saveRealProductPrice(client, product, product.price_cents, true);
        if (error) throw error;
      } catch {
        failed.push(id);
      }
    }
    if (failed.length) setNotice(`${registered} ${failed.length === 1 ? "Un producto nuevo quedó inactivo" : `${failed.length} productos nuevos quedaron inactivos`}: activalo en Productos.`);
  }

  function productCreated(product) {
    setCreating(null);
    if (product.unit_type === "variable") return;
    setCreatedIds((current) => [...current, product.id]);
    // A new product has no stock yet: what arrives now is all of it.
    addProduct(product, { ...receiptLineDraft(product), initialize: true });
  }

  function prepare(event) {
    event.preventDefault();
    operation.clearError();
    setValidation("");
    setNotice("");
    let prepared;
    try {
      prepared = buildReceiptRequest({
        id: crypto.randomUUID(), supplier, date, documentType, documentNumber, total,
        otherSupplierConfirmed: otherSupplier, lines,
      });
    } catch (failure) {
      setValidation(failure.message);
      return;
    }
    void operation.submit(prepared.request);
  }

  // Live sale price for a line, shown while typing; null until the line is complete.
  function linePrice(line) {
    try {
      return calculateReceiptLine(line).priceCents;
    } catch {
      return null;
    }
  }

  const updateLine = (productId, field, value) => setLines((current) =>
    current.map((line) => line.product.id === productId ? { ...line, [field]: value } : line));

  return <div hidden={!visible}>
    <div className="web-page-heading"><h1>Compras</h1></div>
    {notice && <p className="web-success" role="status">{notice}</p>}
    <div className="web-purchases">
      <section className="web-card" aria-labelledby="real-receipt-title">
        <h2 id="real-receipt-title">Recepción de mercadería</h2>
        {(validation || operation.error) && <p className="web-error" role="alert">{validation || operation.error}</p>}
        {operation.storageError && <p className="web-error" role="alert">Este navegador no puede conservar una confirmación pendiente.</p>}
        {creating ? <ReceiptProductEditor client={client} initialFields={creating}
          categories={(catalog?.categories ?? []).map((category) => ({ category }))} suppliers={knownSuppliers}
          onClose={() => setCreating(null)} onSaved={productCreated} />
        : operation.pending ? <div className="web-pending">
          <p>Hay una recepción pendiente de verificar.</p>
          <button type="button" className="web-primary" disabled={operation.busy || operation.storageError}
            onClick={() => operation.submit(operation.pending)}>{operation.busy ? "Confirmando…" : "Reintentar confirmación"}</button>
        </div> : <form className="web-manage-form" onSubmit={prepare}>
          <fieldset className="web-manage-fields">
            <label><span>Proveedor{newSupplier && <span className="web-badge">Proveedor nuevo</span>}</span>
              <input required list={suppliersId} maxLength={150} value={supplier} autoComplete="off"
                placeholder="Elegí o escribí un proveedor" onChange={(event) => setSupplier(event.target.value)} />
              <datalist id={suppliersId}>{knownSuppliers.map((name) => <option key={name} value={name} />)}</datalist>
            </label>
            <label>Fecha de recepción<input required type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
            <label>Tipo de comprobante
              <select required value={documentType} onChange={(event) => setDocumentType(event.target.value)}>
                {Object.entries(receiptDocumentTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>Número de comprobante<input required maxLength={14} value={documentNumber} placeholder="0005-00002528"
              autoComplete="off" onChange={(event) => setDocumentNumber(event.target.value)} /></label>
            <label>Total del comprobante<input inputMode="decimal" value={total} onChange={(event) => setTotal(event.target.value)} /></label>
          </fieldset>
          <label>Buscar producto por nombre o código de barras
            <input type="search" maxLength={150} value={query} onKeyDown={(event) => {
              // Enter (or a scanner) adds the product instead of submitting the receipt.
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (matches === null && query.trim()) setAddOnResults(true);
              else addSearchMatch();
            }} onChange={(event) => {
              setQuery(event.target.value);
              setAddOnResults(false);
              setMatches(null);
              setSearchError(false);
            }} />
          </label>
          {query.trim() && <div>
            {searchError ? <p className="web-error" role="alert">No se pudo buscar el producto.</p>
              : matches === null ? <p role="status">Buscando…</p>
              : <ul className="web-products web-search-results" aria-label="Productos encontrados">
                {matches.map((product) => <li key={product.id}>
                  <button type="button" disabled={lines.some((line) => line.product.id === product.id)} onClick={() => addProduct(product)}>
                    <span><strong>{product.name}</strong>{product.barcode && <small>{product.barcode}</small>}</span>Agregar
                  </button>
                </li>)}
                <li>
                  <button type="button" onClick={() => setCreating(newProductFields(query.trim(), supplier))}>
                    <span><strong>Crear «{query.trim()}»</strong></span>Crear producto
                  </button>
                </li>
              </ul>}
          </div>}
          {lines.map((line) => { const { product, quantity, cost, discount, gain, initialize } = line; const newPrice = linePrice(line); return <div key={product.id} className="web-purchase-line">
            <strong>{product.name}</strong>
            {!createdIds.includes(product.id) && <p className="web-muted">Existencia actual: {stockLabel(product.stock_milli, product.unit_type)}
              {" · "}Precio en Caja: {formatMoney(product.price_cents ?? 0)}{newPrice != null && <> → <strong>{formatMoney(newPrice)}</strong></>}</p>}
            {createdIds.includes(product.id) && newPrice != null && <p className="web-muted">Precio en Caja: <strong>{formatMoney(newPrice)}</strong></p>}
            <div className="web-card-heading">
              <label>Cantidad {product.unit_type === "kg" ? "(kg)" : "(u.)"}
                <input required inputMode={product.unit_type === "kg" ? "decimal" : "numeric"} value={quantity}
                  onChange={(event) => updateLine(product.id, "quantity", event.target.value)} />
              </label>
              <label>Costo {product.unit_type === "kg" ? "por kilo" : "unitario"}
                <input required inputMode="decimal" value={cost}
                  onChange={(event) => updateLine(product.id, "cost", event.target.value)} />
              </label>
              <label>Descuento $
                <input inputMode="decimal" value={discount} placeholder="0"
                  onChange={(event) => updateLine(product.id, "discount", event.target.value)} />
              </label>
              <label>Ganancia %
                <input required inputMode="decimal" value={gain}
                  onChange={(event) => updateLine(product.id, "gain", event.target.value)} />
              </label>
              <button type="button" className="web-quiet" aria-label={`Quitar ${product.name}`}
                onClick={() => setLines((current) => current.filter((line) => line.product.id !== product.id))}>Quitar</button>
            </div>
            {product.stock_milli == null && !createdIds.includes(product.id) && <label className="web-check">
              <input type="checkbox" checked={initialize} onChange={(event) => updateLine(product.id, "initialize", event.target.checked)} />
              La cantidad ingresada es todo el stock actual de {product.name}.
            </label>}
          </div>; })}
          {askOtherSupplier && <label className="web-check">
            <input type="checkbox" checked={otherSupplier} onChange={(event) => setOtherSupplier(event.target.checked)} />
            Es otro proveedor que usa la misma numeración de comprobante.
          </label>}
          <div className="web-manage-actions"><button className="web-primary" disabled={operation.storageError || operation.busy}>
            {operation.busy ? "Registrando…" : "Registrar recepción"}</button></div>
        </form>}
      </section>
      <section className="web-card" aria-labelledby="real-receipt-history-title">
        <h2 id="real-receipt-history-title">Recepciones recientes</h2>
        {historyError ? <p className="web-error" role="alert">No se pudo consultar el historial.</p> : <ReceiptHistory receipts={history} />}
      </section>
    </div>
  </div>;
}
