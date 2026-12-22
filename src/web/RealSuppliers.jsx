import { useEffect, useId, useRef, useState } from "react";
import { receiptDateText } from "./catalogModel.js";
import { focusNextFieldOnEnter } from "./formNavigation.js";
import { getRealSuppliers, saveRealSupplier } from "./supabase.js";
import "./suppliers.css";

const fields = [
  ["name", "Nombre", { required: true, maxLength: 150 }],
  ["legal_name", "Razón social", { maxLength: 150 }],
  ["cuit", "CUIT", { inputMode: "numeric", maxLength: 13, placeholder: "20-12345678-9" }],
  ["phone", "Teléfono", { type: "tel", maxLength: 80 }],
  ["email", "Correo electrónico", { type: "email", maxLength: 150 }],
  ["contact_name", "Contacto", { maxLength: 150 }],
  ["address", "Dirección", { maxLength: 250 }],
  ["notes", "Observaciones", { maxLength: 500 }],
];

const saveErrors = {
  42501: "Tu cuenta no tiene acceso a Proveedores.",
  22023: "Revisá el nombre y los datos del proveedor.",
  P1003: "El proveedor cambió. Volvé a abrir la ficha.",
  P1201: "El CUIT no es válido.",
  P1202: "El correo electrónico no es válido.",
  P1203: "Ese proveedor ya tiene una ficha.",
  P1204: "Otro proveedor ya usa ese CUIT.",
};

export const formatCuit = (cuit) => `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}`;
const draftFrom = (supplier) => ({
  ...Object.fromEntries(fields.map(([key]) => [key, supplier?.[key] ?? ""])),
  cuit: supplier?.cuit ? formatCuit(supplier.cuit) : "",
});

function receiptSummary({ receipt_count: count, last_received_on: last }) {
  if (!count) return "Sin recepciones";
  return `${count === 1 ? "1 recepción" : `${count} recepciones`} · última ${receiptDateText(last)}`;
}

function SupplierEditor({ client, supplier, onClose, onSaved }) {
  const headingId = useId();
  const [draft, setDraft] = useState(() => draftFrom(supplier));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  // A supplier already named in receipts or products keeps its name: it identifies them.
  const known = Boolean(supplier);

  async function submit(event) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      onSaved(await saveRealSupplier(client, supplier?.revision ?? null, draft));
    } catch (failure) {
      setError(saveErrors[failure.code] ?? "No se pudo guardar el proveedor.");
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  return (
    <section className="web-card supplier-editor" aria-labelledby={headingId}>
      <header className="supplier-editor-heading">
        <h2 id={headingId}>{known ? supplier.name : "Nuevo proveedor"}</h2>
        {known && <span className="supplier-pill">{receiptSummary(supplier)}</span>}
      </header>
      <form className="web-manage-form" onSubmit={submit} onKeyDown={focusNextFieldOnEnter}>
        <fieldset className="web-manage-fields supplier-fields" disabled={busy}>
          {fields.filter(([key]) => !known || key !== "name").map(([key, label, attributes]) => (
            <label key={key} className={`supplier-field-${key}`}>{label}
              <input {...attributes} autoFocus={key === (known ? "legal_name" : "name")} value={draft[key]}
                onChange={(event) => { setError(""); setDraft((current) => ({ ...current, [key]: event.target.value })); }} />
            </label>
          ))}
        </fieldset>
        {error && <p className="web-error" role="alert">{error}</p>}
        <div className="web-manage-actions">
          <button type="button" className="web-quiet" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="web-primary supplier-save" disabled={busy}>{busy ? "Guardando…" : "Guardar proveedor"}</button>
        </div>
      </form>
    </section>
  );
}

export function RealSuppliers({ client, visible }) {
  const [query, setQuery] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const suppliers = await getRealSuppliers(client, query.trim(), controller.signal);
        if (!controller.signal.aborted) setList(suppliers);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.code === "42501" ? "Tu cuenta no tiene acceso a Proveedores."
          : "No se pudieron cargar los proveedores.");
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, visible, query, refresh]);

  function open(supplier) {
    setNotice("");
    setEditor({ supplier });
  }

  return (
    <>
      <div className="web-page-heading"><h1>Proveedores</h1>
        <button type="button" className="web-primary supplier-new" disabled={!!editor} onClick={() => open(null)}>Nuevo proveedor</button>
      </div>
      <div className="web-manage product-layout" data-editing={Boolean(editor)}>
        <section className="product-catalog supplier-board" aria-label="Proveedores">
          <label className="supplier-search">Buscar proveedores<input type="search" value={query} maxLength={150} disabled={!!editor}
            placeholder="Nombre, razón social, contacto o CUIT"
            onChange={(event) => { setQuery(event.target.value); setList(null); setError(""); }} /></label>
          {notice && <p className="web-success" role="status">{notice}</p>}
          {error ? <p className="web-error" role="alert">{error}</p>
            : !list ? <p className="web-muted" role="status">Cargando…</p>
            : !list.length ? <p className="web-muted">{query.trim() ? "Sin resultados." : "Todavía no hay proveedores."}</p>
            : <ul className="supplier-tags">
              {list.map((supplier) => {
                const details = [["CUIT", supplier.cuit && formatCuit(supplier.cuit)], ["Teléfono", supplier.phone],
                  ["Contacto", supplier.contact_name]].filter(([, value]) => value);
                return <li key={supplier.name}>
                  <button type="button" className="supplier-tag" disabled={!!editor}
                    aria-current={editor?.supplier?.name === supplier.name ? "true" : undefined} onClick={() => open(supplier)}>
                    <span className="supplier-tag-body">
                      <strong className="supplier-tag-name">{supplier.name}</strong>
                      {supplier.legal_name && supplier.legal_name !== supplier.name
                        && <span className="supplier-tag-legal">{supplier.legal_name}</span>}
                      {details.length > 0 && <span className="supplier-tag-details">
                        {details.map(([label, value]) => <span key={label}><small>{label}</small>{value}</span>)}
                      </span>}
                      {supplier.revision == null && <span className="supplier-pill supplier-pill-missing">Sin ficha</span>}
                    </span>
                    <span className={supplier.receipt_count ? "supplier-tag-receipts" : "supplier-tag-receipts is-empty"}>
                      {supplier.receipt_count ? <>
                        <strong>{supplier.receipt_count}</strong>
                        <span>{supplier.receipt_count === 1 ? "recepción" : "recepciones"}</span>
                        <small>última {receiptDateText(supplier.last_received_on)}</small>
                      </> : <span>Sin recepciones</span>}
                    </span>
                  </button>
                </li>;
              })}
            </ul>}
        </section>
        {editor && <SupplierEditor key={editor.supplier?.name ?? "new"} client={client} supplier={editor.supplier}
          onClose={() => setEditor(null)}
          onSaved={(saved) => {
            setEditor(null);
            setNotice(`${saved.name} guardado.`);
            setList(null);
            setRefresh((value) => value + 1);
          }} />}
      </div>
    </>
  );
}
