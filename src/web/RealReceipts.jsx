import { useEffect, useId, useRef, useState } from "react";
import { Barcode, X } from "@phosphor-icons/react";
import { receiptDateText } from "./catalogModel.js";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { focusNextFieldOnEnter } from "./formNavigation.js";
import { ReceiptProductEditor } from "./RealProducts.jsx";
import {
  buildReceiptRequest, calculateReceiptLine, isNewSupplier, parseReceiptDraft, productsToActivate, receiptDocumentTypes,
  receiptDraftText, receiptLineAlert, receiptLineDraft,
} from "./receiptModel.js";
import { confirmRealReceipt, getRealProductDetails, getRealProducts, saveRealProductPrice, voidRealReceipt } from "./supabase.js";
import { usePendingOperation } from "./usePendingOperation.js";
import "./purchases.css";

const messages = {
  22023: "Revisá el proveedor, la fecha, el comprobante y las cantidades.",
  22007: "La fecha de recepción no es válida.",
  22008: "La fecha de recepción no es válida.",
  23505: "Hay un comprobante repetido o ya registrado para este proveedor.",
  42501: "Tu cuenta no tiene permiso para registrar recepciones.",
  P1102: "Un producto ya no está disponible. Revisá los renglones.",
  P1401: "Esta recepción ya se registró con otros datos.",
  P1402: "Cambió el stock de un producto. Quitalo y volvé a agregarlo.",
  P1403: "Ese comprobante figura en otro proveedor.",
  P1404: "Completá la ganancia sobre costo de cada producto.",
  P1405: "El total del comprobante no coincide con la suma de los productos.",
};

const stockLabel = (amount, unit) => amount == null ? "Sin configurar"
  : `${formatQuantity(amount)} ${unit === "kg" ? "kg" : "un."}`;

// Voiding takes a second click in the same place: it changes stock and prices.
function VoidReceipt({ client, receipt, onVoided }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function confirm() {
    setBusy(true);
    setError("");
    const { error: failure } = await voidRealReceipt(client, receipt.id).then((result) => result, (reason) => ({ error: reason }));
    setBusy(false);
    if (failure) setError("No se pudo anular la compra. Volvé a intentar.");
    else onVoided();
  }

  return <div className="purchase-void">
    {error && <p className="web-error" role="alert">{error}</p>}
    {asking ? <>
      <button type="button" className="web-primary" disabled={busy} onClick={confirm}>{busy ? "Anulando…" : "Sí, anular compra"}</button>
      <button type="button" className="web-quiet" disabled={busy} onClick={() => setAsking(false)}>Cancelar</button>
    </> : <button type="button" className="purchase-link" onClick={() => setAsking(true)}>Anular compra</button>}
  </div>;
}

function ReceiptHistory({ client, receipts, onVoided }) {
  if (receipts === null) return <p role="status" className="web-muted">Cargando recepciones…</p>;
  if (!receipts.length) return <p className="web-muted">Todavía no hay recepciones registradas.</p>;
  return <ul className="purchase-history">{receipts.map((receipt) => (
    <li key={receipt.id} data-voided={receipt.voided_at ? "true" : undefined}>
      <details>
        <summary>
          <span>{receiptDateText(receipt.received_on)}</span>
          <strong>{receipt.supplier}</strong>
          <span className="purchase-history-document">{receipt.document_type && `${receiptDocumentTypes[receipt.document_type]} `}{receipt.documents.join(", ")}</span>
          <span className="purchase-history-total">{receipt.voided_at && <b>Anulada</b>}
            {receipt.declared_total_cents != null && <span>{formatMoney(receipt.declared_total_cents)}</span>}</span>
        </summary>
        <ul>{receipt.items.map((item) => <li key={item.product_id}>
          <span>{item.product_name}</span>
          <small>Ingreso: {stockLabel(item.quantity_milli, item.unit_type)} · {stockLabel(item.before_milli, item.unit_type)} → {stockLabel(item.after_milli, item.unit_type)}</small>
          {item.price_after_cents != null && <small>Precio: {formatMoney(item.price_before_cents ?? 0)} → <b>{formatMoney(item.price_after_cents)}</b></small>}
        </li>)}</ul>
        {!receipt.voided_at && <VoidReceipt client={client} receipt={receipt} onVoided={onVoided} />}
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

function loadDraft(key) {
  try {
    return parseReceiptDraft(localStorage.getItem(key));
  } catch {
    return null;
  }
}

// A quantity never has this many digits: it is a product scanned while the cursor was there.
const scannedCode = /^[0-9]{8,14}$/;

export function RealReceipts({ client, userId, visible }) {
  const draftKey = `pos-real-receipt-draft:${client.supabaseUrl}:${userId}`;
  const [savedDraft] = useState(() => loadDraft(draftKey));
  const formRef = useRef(null);
  const supplierRef = useRef(null);
  const searchRef = useRef(null);
  const resultsRef = useRef(null);
  const errorRef = useRef(null);
  const focusQuantity = useRef(null);
  const suppliersId = useId();
  const [catalog, setCatalog] = useState(null);
  const [creating, setCreating] = useState(null);
  const [createdIds, setCreatedIds] = useState(savedDraft?.createdIds ?? []);
  const [supplier, setSupplier] = useState(savedDraft?.supplier ?? "");
  const [date, setDate] = useState(() => {
    if (savedDraft) return savedDraft.date;
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  });
  const [documentType, setDocumentType] = useState(savedDraft?.documentType ?? "invoice");
  const [documentNumber, setDocumentNumber] = useState(savedDraft?.documentNumber ?? "");
  const [total, setTotal] = useState(savedDraft?.total ?? "");
  const [otherSupplier, setOtherSupplier] = useState(false);
  const [askOtherSupplier, setAskOtherSupplier] = useState(false);
  const [query, setQuery] = useState("");
  const [addOnResults, setAddOnResults] = useState(false);
  const [matches, setMatches] = useState(null);
  const [searchError, setSearchError] = useState(false);
  const [lines, setLines] = useState(savedDraft?.lines ?? []);
  const [validation, setValidation] = useState("");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState(null);
  const [historyError, setHistoryError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const draftText = receiptDraftText({ supplier, date, documentType, documentNumber, total, lines, createdIds });

  useEffect(() => {
    try {
      if (draftText === null) localStorage.removeItem(draftKey);
      else localStorage.setItem(draftKey, draftText);
    } catch {
      // Without browser storage the receipt still works; it just does not survive a reload.
    }
  }, [draftKey, draftText]);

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
    send: (request) => confirmRealReceipt(client, request),
    messages,
    uncertainMessage: "No se pudo verificar la recepción. Reintentá la misma operación.",
    onSuccess(result) {
      const registered = `Recepción de ${result.supplier} registrada. ${result.items.length === 1 ? "Se actualizó 1 producto." : `Se actualizaron ${result.items.length} productos.`}`;
      setNotice(registered);
      void activateCreated(productsToActivate(result.items, createdIds), registered);
      clearForm();
      setRefresh((previous) => previous + 1);
    },
    onRejected(code) {
      if (code === "P1403") setAskOtherSupplier(true);
    },
  });

  const error = validation || operation.error;
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  const pending = operation.pending !== null;
  // The cursor waits where loading starts: the supplier, or the search once there is one.
  useEffect(() => {
    if (visible && !pending) (supplier.trim() ? searchRef : supplierRef).current?.focus();
  }, [visible, pending]);

  function clearForm() {
    setCreatedIds([]);
    setLines([]);
    setSupplier("");
    setDocumentNumber("");
    setDocumentType("invoice");
    setTotal("");
    setOtherSupplier(false);
    setAskOtherSupplier(false);
  }

  function discard() {
    if (lines.length && !window.confirm("¿Descartar esta recepción?")) return;
    clearForm();
    setValidation("");
    operation.clearError();
    supplierRef.current?.focus();
  }

  function addProduct(product) {
    focusQuantity.current = product.id;
    setLines((current) => [...current, receiptLineDraft(product)]);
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
    addProduct(product);
  }

  // Arrows walk from the search through the results; Enter on a result adds it.
  function moveThroughResults(event) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const stops = [searchRef.current, ...resultsRef.current?.querySelectorAll("button:enabled") ?? []];
    if (stops.length === 1) return;
    event.preventDefault();
    stops[stops.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  }

  function removeLine(productId) {
    setLines((current) => current.filter((line) => line.product.id !== productId));
    searchRef.current?.focus();
  }

  // Scanning the next product while the cursor waits for a quantity searches it instead.
  function scanFromQuantity(event, productId) {
    const code = event.currentTarget.value.trim();
    if (event.key !== "Enter" || !scannedCode.test(code)) return;
    event.preventDefault();
    updateLine(productId, "quantity", "");
    setQuery(code);
    setMatches(null);
    setSearchError(false);
    setAddOnResults(true);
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

  // Live sale price and subtotal for a line, shown while typing; null until the line is complete.
  function lineFigures(line) {
    try {
      return calculateReceiptLine(line);
    } catch {
      return null;
    }
  }

  const figures = lines.map(lineFigures);
  // What is owed to the supplier does not depend on the gain, which is the last field to be typed.
  const linesTotal = lines.reduce((sum, line) => sum + (lineFigures({ ...line, gain: "0" })?.subtotalCents ?? 0), 0);

  const updateLine = (productId, field, value) => setLines((current) =>
    current.map((line) => line.product.id === productId ? { ...line, [field]: value } : line));

  const priceAlerts = lines.flatMap((line) => {
    const alert = receiptLineAlert(line);
    return alert ? [{ id: line.product.id, name: line.product.name, alert }] : [];
  });

  // A new warning makes the fixed bar taller: keep the field being typed above it.
  useEffect(() => {
    const field = document.activeElement;
    if (priceAlerts.length && field?.closest(".purchase-lines")) field.scrollIntoView({ block: "nearest" });
  }, [priceAlerts.length]);

  // The results open between the search and the fixed bar, never behind it.
  useEffect(() => {
    if (matches) resultsRef.current?.scrollIntoView({ block: "nearest" });
  }, [matches]);

  // F4 registers from anywhere on the screen, like charging in Caja.
  useEffect(() => {
    if (!visible) return;
    function handleShortcut(event) {
      if (event.key !== "F4" || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      if (!operation.busy && !operation.storageError) formRef.current?.requestSubmit();
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  });

  const errorNotice = error && <p className="web-error" role="alert" ref={errorRef}>{error}</p>;

  return <div hidden={!visible} className="purchase-page">
    <div className="web-page-heading"><h1>Compras</h1></div>
    {notice && <p className="web-success" role="status">{notice}</p>}
    <div className="web-purchases">
      <section aria-label="Recepción de mercadería">
        {operation.storageError && <p className="web-error" role="alert">Este navegador no puede conservar una confirmación pendiente.</p>}
        {creating ? <ReceiptProductEditor client={client} initialFields={creating}
          categories={(catalog?.categories ?? []).map((category) => ({ category }))} suppliers={knownSuppliers}
          onClose={() => setCreating(null)} onSaved={productCreated} />
        : operation.pending ? <div className="web-pending">
          {errorNotice}
          <p>Hay una recepción pendiente de verificar.</p>
          <button type="button" className="web-primary" disabled={operation.busy || operation.storageError}
            onClick={() => operation.submit(operation.pending)}>{operation.busy ? "Confirmando…" : "Reintentar confirmación"}</button>
        </div> : <form className="purchase-form" ref={formRef} onSubmit={prepare} onKeyDown={focusNextFieldOnEnter}>
          <fieldset className="purchase-head">
            <label className="purchase-supplier"><span>Proveedor{newSupplier && <b> nuevo</b>}</span>
              <input ref={supplierRef} required list={suppliersId} maxLength={150} value={supplier} autoComplete="off"
                placeholder="Elegí o escribí un proveedor" onChange={(event) => setSupplier(event.target.value)} />
              <datalist id={suppliersId}>{knownSuppliers.map((name) => <option key={name} value={name} />)}</datalist>
            </label>
            <label>Fecha<input required type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
            <label>Tipo de comprobante
              <select required value={documentType} onChange={(event) => setDocumentType(event.target.value)}>
                {Object.entries(receiptDocumentTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>Número de comprobante<input required maxLength={14} value={documentNumber} placeholder="0005-00002528"
              autoComplete="off" onChange={(event) => setDocumentNumber(event.target.value)} /></label>
            <label>Total del comprobante<input inputMode="decimal" value={total} onChange={(event) => setTotal(event.target.value)} /></label>
          </fieldset>
          <div className="purchase-search" onKeyDown={moveThroughResults}>
            <label className="purchase-scan">
              <Barcode size={24} aria-hidden="true" />
              <input ref={searchRef} type="search" maxLength={150} value={query} aria-label="Buscar producto por nombre o código de barras"
                placeholder="Escaneá o buscá un producto" onKeyDown={(event) => {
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
            {query.trim() && <div className="purchase-results" ref={resultsRef}>
              {searchError ? <p className="web-error" role="alert">No se pudo buscar el producto.</p>
                : matches === null ? <p role="status">Buscando…</p>
                : <ul className="web-products" aria-label="Productos encontrados">
                  {matches.map((product) => <li key={product.id}>
                    <button type="button" disabled={lines.some((line) => line.product.id === product.id)} onClick={() => addProduct(product)}>
                      <span>{product.name}</span>{product.barcode && <small>{product.barcode}</small>}
                    </button>
                  </li>)}
                  <li>
                    <button type="button" onClick={() => setCreating(newProductFields(query.trim(), supplier))}>
                      <strong>Crear «{query.trim()}»</strong>
                    </button>
                  </li>
                </ul>}
            </div>}
          </div>
          {lines.length > 0 && <table className="purchase-lines" onFocus={(event) => event.target.scrollIntoView({ block: "nearest" })}>
            <thead><tr>
              <th scope="col">Producto</th><th scope="col">Cantidad</th><th scope="col">Costo $</th><th scope="col">Descuento $</th>
              <th scope="col">Ganancia %</th><th scope="col">Precio en Caja</th><td />
            </tr></thead>
            <tbody>{lines.map((line, index) => {
              const { product, quantity, cost, discount, gain } = line;
              const created = createdIds.includes(product.id);
              const kilo = product.unit_type === "kg";
              const oldPrice = created ? null : product.price_cents ?? 0;
              const newPrice = figures[index]?.priceCents ?? null;
              const alerted = priceAlerts.some((alert) => alert.id === product.id);
              return <tr key={product.id} data-alert={alerted ? "true" : undefined}>
                <th scope="row">{product.name}
                  {!created && product.stock_milli != null && <small>Existencia: {stockLabel(product.stock_milli, product.unit_type)}</small>}</th>
                <td data-label={kilo ? "Cant. (kg)" : "Cantidad"}><span className="purchase-quantity">
                  <input required inputMode={kilo ? "decimal" : "numeric"} value={quantity} aria-label={`Cantidad de ${product.name} (${kilo ? "kg" : "unidades"})`}
                    ref={(element) => {
                      if (!element || focusQuantity.current !== product.id) return;
                      focusQuantity.current = null;
                      element.focus();
                    }} onKeyDown={(event) => scanFromQuantity(event, product.id)}
                    onChange={(event) => updateLine(product.id, "quantity", event.target.value)} />
                  <small aria-hidden="true">{kilo ? "kg" : "un."}</small></span></td>
                <td data-label="Costo $"><input required inputMode="decimal" value={cost} aria-label={`Costo ${kilo ? "por kilo" : "unitario"} de ${product.name}`}
                  onChange={(event) => updateLine(product.id, "cost", event.target.value)} /></td>
                <td data-label="Desc. $"><input inputMode="decimal" value={discount} placeholder="0" aria-label={`Descuento en pesos de ${product.name}`}
                  onChange={(event) => updateLine(product.id, "discount", event.target.value)} /></td>
                <td data-label="Gan. %"><input required inputMode="decimal" value={gain} aria-label={`Ganancia sobre costo de ${product.name} (%)`} onKeyDown={(event) => {
                  // Enter on the last line goes back to the search, to load the next product.
                  if (event.key !== "Enter" || index < lines.length - 1) return;
                  event.preventDefault();
                  searchRef.current?.focus();
                }} onChange={(event) => updateLine(product.id, "gain", event.target.value)} /></td>
                <td className="purchase-price" data-label="Precio en Caja">
                  {newPrice != null ? <strong>{formatMoney(newPrice)}</strong> : <span>{oldPrice ? formatMoney(oldPrice) : "—"}</span>}
                  {newPrice != null && oldPrice > 0 && oldPrice !== newPrice && <s>{formatMoney(oldPrice)}</s>}
                </td>
                <td className="purchase-remove"><button type="button" title="Quitar" aria-label={`Quitar ${product.name}`}
                  onClick={() => removeLine(product.id)}><X size={18} aria-hidden="true" /></button></td>
              </tr>;
            })}</tbody>
          </table>}
          {askOtherSupplier && <label className="web-check">
            <input type="checkbox" checked={otherSupplier} onChange={(event) => setOtherSupplier(event.target.checked)} />
            Es otro proveedor que usa la misma numeración de comprobante.
          </label>}
          <div className="purchase-bar">
            {priceAlerts.length > 0 && <div className="web-warning" role="status">
              <strong>Revisá el costo</strong>
              <ul>{priceAlerts.map(({ id, name, alert }) => <li key={id}>{name} · {alert}</li>)}</ul>
            </div>}
            {errorNotice}
            {lines.length > 0 && <p className="purchase-total">
              <span>Total · {lines.length === 1 ? "1 producto" : `${lines.length} productos`}</span>
              <strong>{formatMoney(linesTotal)}</strong>
            </p>}
            {draftText !== null && <button type="button" className="purchase-link" onClick={discard}>Descartar</button>}
            <button className="web-primary purchase-submit" aria-keyshortcuts="F4" disabled={operation.storageError || operation.busy}>
              <kbd>F4</kbd> {operation.busy ? "Registrando…" : "Registrar recepción"}</button>
          </div>
        </form>}
      </section>
      <section aria-labelledby="real-receipt-history-title">
        <h2 id="real-receipt-history-title">Recepciones recientes</h2>
        {historyError ? <p className="web-error" role="alert">No se pudo consultar el historial.</p> : <ReceiptHistory client={client} receipts={history}
          onVoided={() => setRefresh((value) => value + 1)} />}
      </section>
    </div>
  </div>;
}
