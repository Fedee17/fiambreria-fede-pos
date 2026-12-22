import { useEffect, useId, useRef, useState } from "react";
import { receiptDateText } from "./catalogModel.js";
import { focusNextFieldOnEnter } from "./formNavigation.js";
import { getRealSuppliers, saveRealSupplier } from "./supabase.js";
import "./suppliers.css";

const fields = [
  ["name", "Nombre", { required: true, maxLength: 150 }],
  ["phone", "Teléfono", { type: "tel", maxLength: 80 }],
  ["contact_name", "Contacto", { maxLength: 150 }],
  ["email", "Correo electrónico", { type: "email", maxLength: 150 }],
  ["cuit", "CUIT", { inputMode: "numeric", maxLength: 13, placeholder: "20-12345678-9" }],
  ["legal_name", "Razón social", { maxLength: 150 }],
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

const formatCuit = (cuit) => `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}`;
const draftFrom = (supplier) => ({
  ...Object.fromEntries(fields.map(([key]) => [key, supplier?.[key] ?? ""])),
  cuit: supplier?.cuit ? formatCuit(supplier.cuit) : "",
});

function receiptSummary({ receipt_count: count, last_received_on: last }) {
  return `${count === 1 ? "1 recepción" : `${count} recepciones`} · última ${receiptDateText(last)}`;
}

function SupplierEditor({ client, supplier, onClose, onLock, onSaved }) {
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
    onLock();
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
      <h2 id={headingId}>{known ? supplier.name : "Nuevo proveedor"}</h2>
      {supplier?.receipt_count > 0 && <p className="web-muted">{receiptSummary(supplier)}</p>}
      <form className="web-manage-form" onSubmit={submit} onKeyDown={focusNextFieldOnEnter}>
        <fieldset className="web-manage-fields supplier-fields" disabled={busy}>
          {fields.filter(([key]) => !known || key !== "name").map(([key, label, attributes]) => (
            <label key={key} className={`supplier-field-${key}`}>{label}
              <input {...attributes} autoFocus={key === (known ? "phone" : "name")} value={draft[key]}
                onChange={(event) => { onLock(); setError(""); setDraft((current) => ({ ...current, [key]: event.target.value })); }} />
            </label>
          ))}
        </fieldset>
        {error && <p className="web-error" role="alert">{error}</p>}
        <div className="web-manage-actions">
          <button type="button" className="web-quiet" onClick={onClose} disabled={busy}>Cancelar</button>
          <button className="web-primary" disabled={busy}>{busy ? "Guardando…" : "Guardar proveedor"}</button>
        </div>
      </form>
    </section>
  );
}

export function RealSuppliers({ client, visible }) {
  const [query, setQuery] = useState("");
  const [refresh, setRefresh] = useState(0);
  // The suppliers and the search they answer. They stay on screen until the next answer arrives.
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  // `locked`: the open sheet has changes, so another supplier cannot replace it.
  const [editor, setEditor] = useState(null);
  const [notice, setNotice] = useState("");
  const search = useRef(null);
  // Enter pressed before the answer arrived: the first supplier opens when it does.
  const enterTerm = useRef(null);
  const term = query.trim();
  const locked = Boolean(editor?.locked);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const suppliers = await getRealSuppliers(client, term, controller.signal);
        if (controller.signal.aborted) return;
        setList({ term, suppliers });
        if (enterTerm.current === term && suppliers.length) open(suppliers[0]);
        enterTerm.current = null;
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.code === "42501" ? "Tu cuenta no tiene acceso a Proveedores."
          : "No se pudieron cargar los proveedores.");
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, visible, term, refresh]);

  // Back to the search with its text selected: typing looks for the next supplier.
  useEffect(() => {
    if (!visible || editor) return;
    search.current?.focus({ preventScroll: true });
    search.current?.select();
  }, [visible, editor]);

  function open(supplier) {
    setNotice("");
    setEditor({ supplier, locked: false });
  }

  function openFirst() {
    if (!term) return;
    if (list?.term !== term) enterTerm.current = term;
    else if (list.suppliers.length) open(list.suppliers[0]);
  }

  return (
    <>
      <div className="web-page-heading supplier-heading" data-editing={Boolean(editor)}><h1>Proveedores</h1>
        <input ref={search} type="search" aria-label="Buscar proveedores" value={query} maxLength={150} disabled={locked}
          placeholder="Nombre, razón social, contacto o CUIT"
          onChange={(event) => { enterTerm.current = null; setQuery(event.target.value); setError(""); setNotice(""); }}
          onKeyDown={(event) => { if (event.key === "Enter") openFirst(); }} />
        <button type="button" className="web-primary" disabled={!!editor} onClick={() => open(null)}>Nuevo proveedor</button>
      </div>
      <div className="web-manage product-layout" data-editing={Boolean(editor)}>
        <section className="product-catalog supplier-board" aria-label="Proveedores">
          {notice && <p className="web-success" role="status">{notice}</p>}
          {error ? <p className="web-error" role="alert">{error}</p>
            : !list ? <p className="web-muted" role="status">Cargando…</p>
            : !list.suppliers.length ? <p className="web-muted">{list.term ? "Sin resultados." : "Todavía no hay proveedores."}</p>
            : <>
              <div className="supplier-columns" aria-hidden="true"><span>Nombre</span><span>Contacto</span><span>Teléfono</span><span>Última compra</span></div>
              <ul className="supplier-list">
                {list.suppliers.map((supplier) => <li key={supplier.name}>
                  <button type="button" className="supplier-row" disabled={locked}
                    aria-current={editor?.supplier?.name === supplier.name ? "true" : undefined} onClick={() => open(supplier)}>
                    <span className="supplier-name"><strong>{supplier.name}</strong>
                      {supplier.legal_name && supplier.legal_name !== supplier.name && <small>{supplier.legal_name}</small>}</span>
                    <span>{supplier.contact_name}</span>
                    <span>{supplier.phone}</span>
                    <span>{supplier.last_received_on && receiptDateText(supplier.last_received_on)}</span>
                  </button>
                </li>)}
              </ul>
            </>}
        </section>
        {editor && <SupplierEditor key={editor.supplier?.name ?? "new"} client={client} supplier={editor.supplier}
          onClose={() => setEditor(null)}
          onLock={() => setEditor((current) => current && !current.locked ? { ...current, locked: true } : current)}
          onSaved={(saved) => {
            setEditor(null);
            setNotice(`${saved.name} guardado.`);
            setRefresh((value) => value + 1);
          }} />}
      </div>
    </>
  );
}
