import { useEffect, useState } from "react";
import { moneyToCents, quantityToMilli } from "../../electron/database/valueConverters.mjs";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { getRealProducts } from "./supabase.js";
import { usePendingOperation } from "./usePendingOperation.js";

const messages = {
  22023: "Revisá el proveedor, la fecha, los comprobantes y las cantidades.",
  22007: "La fecha de recepción no es válida.",
  22008: "La fecha de recepción no es válida.",
  23505: "Hay un comprobante repetido o ya registrado para este proveedor.",
  42501: "Tu cuenta no tiene permiso para registrar recepciones.",
  P1102: "Un producto ya no está disponible. Revisá los renglones.",
  P1401: "Esta recepción ya se registró con otros datos.",
  P1402: "Confirmá el conteo inicial de los artículos sin stock configurado.",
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
          <small>{receipt.documents.join(", ")}{receipt.declared_total_cents != null && ` · ${formatMoney(receipt.declared_total_cents)}`}</small>
        </summary>
        <ul>{receipt.items.map((item) => <li key={item.product_id}>
          <strong>{item.product_name}</strong>
          <small>Ingreso: {stockLabel(item.quantity_milli, item.unit_type)} · {stockLabel(item.before_milli, item.unit_type)} → {stockLabel(item.after_milli, item.unit_type)}</small>
        </li>)}</ul>
      </details>
    </li>
  ))}</ul>;
}

export function RealReceipts({ client, userId, visible }) {
  const [supplier, setSupplier] = useState("");
  const [date, setDate] = useState("");
  const [documents, setDocuments] = useState("");
  const [total, setTotal] = useState("");
  const [initialize, setInitialize] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState(null);
  const [searchError, setSearchError] = useState(false);
  const [lines, setLines] = useState([]);
  const [review, setReview] = useState(null);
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

  const operation = usePendingOperation({
    key: `pos-real-receipt:${client.supabaseUrl}:${userId}`,
    send: ({ p_request_id, p_form }) => client.rpc("pos_confirm_real_receipt", { p_id: p_request_id, p_form }),
    messages,
    uncertainMessage: "No se pudo verificar la recepción. Reintentá la misma operación.",
    onSuccess(result) {
      setNotice(`Recepción de ${result.supplier} registrada. Se actualizaron ${result.items.length} productos.`);
      setReview(null);
      setLines([]);
      setSupplier("");
      setDocuments("");
      setTotal("");
      setInitialize(false);
      setRefresh((previous) => previous + 1);
    },
    onRejected() { setReview(null); },
  });

  function addProduct(product) {
    setLines((current) => [...current, { product, quantity: "" }]);
    setQuery("");
    setMatches(null);
    setValidation("");
  }

  function prepare(event) {
    event.preventDefault();
    operation.clearError();
    setValidation("");
    setNotice("");
    try {
      const refs = documents.split(/[\n,]+/).map((ref) => ref.trim()).filter(Boolean);
      if (!refs.length || refs.length > 15 || refs.some((ref) => !/^\d{4,5}-\d{8}$/.test(ref))) {
        throw new Error("Ingresá de uno a quince comprobantes con formato 0005-00002528.");
      }
      if (!lines.length || lines.length > 150) throw new Error("Agregá entre 1 y 150 productos.");
      if (!initialize && lines.some(({ product }) => product.stock_milli == null)) {
        throw new Error(messages.P1402);
      }
      const items = lines.map(({ product, quantity }) => {
        const amount = quantityToMilli(quantity);
        if (!amount || (product.unit_type === "unit" && amount % 1000)) throw new Error(`Revisá la cantidad de ${product.name}.`);
        return { product_id: product.id, quantity_milli: amount };
      });
      setReview({ p_request_id: crypto.randomUUID(), p_form: {
        supplier: supplier.trim(), received_on: date, documents: refs, declared_total_cents: moneyToCents(total),
        initialize_stock: initialize, items,
      } });
    } catch (failure) {
      setValidation(failure.message);
    }
  }

  return <div hidden={!visible}>
    <div className="web-page-heading"><h1>Compras</h1></div>
    {notice && <p className="web-success" role="status">{notice}</p>}
    <div className="web-purchases">
      <section className="web-card" aria-labelledby="real-receipt-title">
        <h2 id="real-receipt-title">Recepción de mercadería</h2>
        {(validation || operation.error) && <p className="web-error" role="alert">{validation || operation.error}</p>}
        {operation.storageError && <p className="web-error" role="alert">Este navegador no puede conservar una confirmación pendiente.</p>}
        {operation.pending ? <div className="web-pending">
          <p>Hay una recepción pendiente de verificar.</p>
          <button type="button" className="web-primary" disabled={operation.busy || operation.storageError}
            onClick={() => operation.submit(operation.pending)}>{operation.busy ? "Confirmando…" : "Reintentar confirmación"}</button>
        </div> : review ? <div className="web-pending">
          <h3>Confirmá el ingreso</h3>
          <p>{review.p_form.supplier} · {review.p_form.documents.join(", ")}</p>
          <ul>{review.p_form.items.map((item, index) => <li key={item.product_id}>
            {lines[index].product.name} · {stockLabel(item.quantity_milli, lines[index].product.unit_type)}
          </li>)}</ul>
          <div className="web-manage-actions">
            <button type="button" className="web-quiet" onClick={() => setReview(null)}>Volver a editar</button>
            <button type="button" className="web-primary" disabled={operation.storageError}
              onClick={() => operation.submit(review)}>Registrar recepción</button>
          </div>
        </div> : <form className="web-manage-form" onSubmit={prepare}>
          <fieldset className="web-manage-fields">
            <label>Proveedor<input required maxLength={150} value={supplier} onChange={(event) => setSupplier(event.target.value)} /></label>
            <label>Fecha de recepción<input required type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
            <label>Comprobantes<textarea required rows={2} value={documents} placeholder="Uno por línea" maxLength={240}
              onChange={(event) => setDocuments(event.target.value)} /></label>
            <label>Total de los comprobantes<input inputMode="decimal" value={total} onChange={(event) => setTotal(event.target.value)} /></label>
          </fieldset>
          <label>Buscar producto por nombre, código o barras
            <input type="search" maxLength={150} value={query} onChange={(event) => {
              setQuery(event.target.value);
              setMatches(null);
              setSearchError(false);
            }} />
          </label>
          {query.trim() && <div>
            {searchError ? <p className="web-error" role="alert">No se pudo buscar el producto.</p>
              : matches === null ? <p role="status">Buscando…</p>
              : !matches.length ? <p>Sin resultados.</p>
              : <ul className="web-products web-search-results" aria-label="Productos encontrados">
                {matches.map((product) => <li key={product.id}>
                  <button type="button" disabled={lines.some((line) => line.product.id === product.id)} onClick={() => addProduct(product)}>
                    <span><strong>{product.name}</strong><small>{product.code}</small></span>Agregar
                  </button>
                </li>)}
              </ul>}
          </div>}
          {lines.map(({ product, quantity }) => <div key={product.id} className="web-purchase-line">
            <strong>{product.name}</strong>
            <p className="web-muted">Existencia actual: {stockLabel(product.stock_milli, product.unit_type)}</p>
            <div className="web-card-heading">
              <label>Cantidad recibida {product.unit_type === "kg" ? "(kg)" : "(unidades)"}
                <input required inputMode={product.unit_type === "kg" ? "decimal" : "numeric"} value={quantity}
                  onChange={(event) => {
                    const value = event.target.value;
                    setLines((current) => current.map((line) => line.product.id === product.id ? { ...line, quantity: value } : line));
                  }} />
              </label>
              <button type="button" className="web-quiet" aria-label={`Quitar ${product.name}`}
                onClick={() => setLines((current) => current.filter((line) => line.product.id !== product.id))}>Quitar</button>
            </div>
          </div>)}
          {lines.some(({ product }) => product.stock_milli == null) && <label className="web-check">
            <input type="checkbox" checked={initialize} onChange={(event) => setInitialize(event.target.checked)} />
            La cantidad ingresada es todo el stock actual de los artículos sin configurar.
          </label>}
          <div className="web-manage-actions"><button className="web-primary" disabled={operation.storageError}>Revisar recepción</button></div>
        </form>}
      </section>
      <section className="web-card" aria-labelledby="real-receipt-history-title">
        <div className="web-card-heading"><h2 id="real-receipt-history-title">Recepciones recientes</h2>
          <button type="button" className="web-quiet" onClick={() => setRefresh((previous) => previous + 1)}>Actualizar</button>
        </div>
        {historyError ? <p className="web-error" role="alert">No se pudo consultar el historial.</p> : <ReceiptHistory receipts={history} />}
      </section>
    </div>
  </div>;
}
