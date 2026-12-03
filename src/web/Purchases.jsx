import { useCallback, useEffect, useRef, useState } from "react";
import { getPurchaseDocumentType } from "../data/purchaseDocuments.js";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { PurchaseForm } from "./PurchaseForm.jsx";
import { confirmTestPurchase, getTestCatalog, getTestPurchaseDrafts, getTestPurchases, saveTestPurchaseDraft } from "./supabase.js";
import { usePendingOperation } from "./usePendingOperation.js";

const rejectionMessages = {
  P1101: "Ya existe una compra de ese proveedor con el mismo comprobante.",
  P1102: "Cambió un producto o proveedor. Revisá el catálogo e intentá de nuevo.",
  P1301: "El borrador cambió o ya se confirmó. Volvé a abrirlo o iniciá otra compra.",
  "22007": "Ingresá una fecha de comprobante válida.",
  "22008": "Ingresá una fecha de comprobante válida.",
  "22023": "Revisá el comprobante, las líneas y el total de la compra.",
};

const blankEditor = () => ({ id: crypto.randomUUID(), revision: null, form: null });

function PurchaseDraftList({ drafts, suppliers, editor, disabled, onOpen }) {
  if (!drafts.length) return null;
  return (
    <section className="web-card" aria-labelledby="purchase-draft-title">
      <h2 id="purchase-draft-title">Borradores guardados</h2>
      <ul className="web-products">
        {drafts.map((draft) => {
          const supplier = suppliers.find(({ id }) => id === draft.form.document.supplierId);
          return <li key={draft.id}>
            <button type="button" disabled={disabled} aria-current={editor.id === draft.id || undefined}
              onClick={() => onOpen(draft)}>
              <span><strong>{supplier?.name ?? "Sin proveedor"}</strong>
                <small>{draft.form.lines.length} {draft.form.lines.length === 1 ? "línea" : "líneas"} · {new Date(draft.updated_at).toLocaleString("es-AR")}</small>
              </span>
              <span>Abrir</span>
            </button>
          </li>;
        })}
      </ul>
    </section>
  );
}

function PurchaseHistory({ history, suppliers, supplierId, onSelect, disabled, loading, error }) {
  return (
    <section className="web-card" aria-labelledby="purchase-history-title">
      <h2 id="purchase-history-title">Compras recientes</h2>
      <label className="web-history-filter">Filtrar por proveedor
        <select value={supplierId} onChange={(event) => onSelect(event.target.value)} disabled={disabled}>
          <option value="">Todos los proveedores</option>
          {suppliers.map(({ id, name, active }) =>
            <option key={id} value={id}>{name}{active ? "" : " (inactivo)"}</option>)}
        </select>
      </label>
      {loading ? <p className="web-muted" role="status">Cargando historial…</p>
        : error ? <p className="web-muted">Volvé a actualizar para consultar el historial.</p>
        : !history.length ? <p className="web-muted">{supplierId ? "Este proveedor no tiene compras de prueba." : "Todavía no hay compras de prueba."}</p> : (
        <ul className="web-history">
          {history.map((purchase) => (
            <li key={purchase.id}>
              <details>
                <summary>
                  <strong>{purchase.supplier_name}</strong> · {formatMoney(purchase.total_cents)}
                  <small>{getPurchaseDocumentType(purchase.document_type)?.label} {purchase.document_identity} · {purchase.document_date}</small>
                </summary>
                <ul>
                  {purchase.items.map((item) => <li key={item.product_id}>
                    <strong>{item.product_name}</strong> · {formatQuantity(item.quantity_milli)} {item.unit_type === "kg" ? "kg" : "u."}
                    <small>Precio {formatMoney(item.price_before_cents)} → {formatMoney(item.price_after_cents)}</small>
                  </li>)}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Purchases({ client, userId, visible }) {
  const [state, setState] = useState({ products: [], suppliers: [], history: [], drafts: [], loading: true, error: "" });
  const [supplierId, setSupplierId] = useState("");
  const [notice, setNotice] = useState("");
  const [formVersion, setFormVersion] = useState(0);
  const [editor, setEditor] = useState(blankEditor);
  const [dirty, setDirty] = useState(false);
  const [draftToOpen, setDraftToOpen] = useState(null);
  const [draftError, setDraftError] = useState("");
  const [saving, setSaving] = useState(false);
  const formHeading = useRef(null);
  const savingDraft = useRef(false);
  const inFlight = useRef(null);

  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setState((previous) => ({ ...previous, loading: true, error: "" }));
    try {
      const [catalog, history, drafts] = await Promise.all([
        getTestCatalog(client, controller.signal), getTestPurchases(client, supplierId, controller.signal),
        getTestPurchaseDrafts(client, controller.signal),
      ]);
      if (!controller.signal.aborted) setState({ ...catalog, history, drafts, loading: false, error: "" });
    } catch {
      if (!controller.signal.aborted) setState((previous) => ({
        ...previous, loading: false, error: "No se pudieron cargar compras y catálogo.",
      }));
    }
  }, [client, supplierId]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh, visible]);

  const purchase = usePendingOperation({
    key: `pos-test-purchase:${client.supabaseUrl}:${userId}`,
    send: (request) => confirmTestPurchase(client, request),
    messages: rejectionMessages,
    uncertainMessage: "No se pudo verificar la compra. Reintentá la misma confirmación.",
    onSuccess: (result) => {
      setNotice(`Compra de prueba registrada por ${formatMoney(result.total_cents)}.`);
      setEditor(blankEditor());
      setDraftToOpen(null);
      setFormVersion((previous) => previous + 1);
      void refresh();
    },
    onRejected: (code) => { if (code === "P1102" || code === "P1301") void refresh(); },
  });

  function openDraft(draft = blankEditor()) {
    setEditor(draft);
    setDraftToOpen(null);
    setDraftError("");
    setNotice("");
    purchase.clearError();
    setFormVersion((previous) => previous + 1);
    formHeading.current?.focus();
  }

  function chooseDraft(draft = blankEditor()) {
    if (dirty) {
      setDraftToOpen(draft);
      formHeading.current?.focus();
      return;
    }
    openDraft(draft);
  }

  async function saveDraft(form) {
    if (savingDraft.current || purchase.pending) return;
    savingDraft.current = true;
    setSaving(true);
    setDraftError("");
    setNotice("");
    try {
      const { data, error } = await saveTestPurchaseDraft(client, editor, form);
      if (error) throw error;
      setEditor(data);
      setDraftToOpen(null);
      setState((previous) => ({ ...previous, drafts: [data, ...previous.drafts.filter(({ id }) => id !== data.id)] }));
      setNotice("Borrador guardado.");
    } catch (error) {
      setDraftError(rejectionMessages[error.code] ?? "No se pudo comprobar el guardado. Volvé a intentar.");
      if (error.code === "P1301") void refresh();
    } finally {
      savingDraft.current = false;
      setSaving(false);
    }
  }

  const products = new Map(state.products.filter(({ active, unit_type }) => active && unit_type !== "variable").map((item) => [item.id, item]));
  const suppliers = state.suppliers.filter(({ active }) => active);
  const lockActions = state.loading || saving || !!purchase.pending;
  return (
    <div hidden={!visible}>
      <div className="web-page-heading">
        <h1>Compras</h1>
        <button type="button" className="web-quiet" disabled={lockActions} onClick={refresh}>Actualizar</button>
      </div>
      {notice && <p className="web-success" role="status">{notice}</p>}
      <div className="web-purchases">
        <section className="web-card" aria-labelledby="new-purchase-title">
          <div className="web-card-heading">
            <h2 id="new-purchase-title" tabIndex={-1} ref={formHeading}>{editor.revision ? "Editar borrador" : "Nueva compra"}</h2>
            {editor.revision && <button type="button" className="web-quiet" disabled={lockActions} onClick={() => chooseDraft()}>
              Nueva compra
            </button>}
          </div>
          {state.error && <p className="web-error" role="alert">{state.error}</p>}
          {purchase.error && <p className="web-error" role="alert">{purchase.error}</p>}
          {draftError && <p className="web-error" role="alert">{draftError}</p>}
          {draftToOpen && <div className="web-pending">
            <p role="status">Hay cambios sin guardar en la compra actual.</p>
            <div className="web-manage-actions">
              <button type="button" className="web-quiet" onClick={() => setDraftToOpen(null)}>Seguir editando</button>
              <button type="button" className="web-quiet" disabled={lockActions} onClick={() => openDraft(draftToOpen)}>Cambiar sin guardar</button>
            </div>
          </div>}
          {purchase.storageError && <p className="web-error" role="alert">No se puede recuperar la compra en este navegador.</p>}
          {purchase.pending && <div className="web-pending">
            <p>Hay una compra pendiente de confirmar.</p>
            <button className="web-primary" type="button" disabled={purchase.busy || purchase.storageError}
              onClick={() => purchase.submit(purchase.pending)}>{purchase.busy ? "Confirmando…" : "Reintentar confirmación"}</button>
          </div>}
          {state.loading && <p className="web-muted" role="status">Cargando compras y catálogo…</p>}
          {!state.loading && !state.error && (!products.size || !suppliers.length) &&
            <p className="web-muted">Cargá un proveedor activo y al menos un producto activo para iniciar.</p>}
          <div hidden={!!purchase.pending || state.loading || !!state.error || purchase.storageError || !products.size || !suppliers.length}>
            <PurchaseForm key={formVersion} products={products} suppliers={suppliers}
              saved={editor.form} saving={saving} onDirty={setDirty} onSave={saveDraft} onSubmit={(request) => {
              if (savingDraft.current) return;
              setNotice("");
              setDraftError("");
              void purchase.submit(editor.revision ? {
                ...request, p_draft_id: editor.id, p_draft_revision: editor.revision,
              } : request);
            }} />
          </div>
        </section>
        <div className="web-purchase-side">
          <PurchaseDraftList drafts={state.drafts} suppliers={state.suppliers} editor={editor} disabled={lockActions || !!state.error} onOpen={chooseDraft} />
          <PurchaseHistory history={state.history} suppliers={state.suppliers} supplierId={supplierId}
            loading={state.loading} error={state.error} disabled={!state.suppliers.length || saving || purchase.busy}
            onSelect={(id) => {
              if (id === supplierId) return;
              setState((previous) => ({ ...previous, loading: true }));
              setSupplierId(id);
            }} />
        </div>
      </div>
    </div>
  );
}
