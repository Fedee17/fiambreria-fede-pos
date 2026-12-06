import { useEffect, useState } from "react";
import { PURCHASE_DOCUMENT_TYPES, getPurchaseDocumentType } from "../data/purchaseDocuments.js";
import { formatMoney } from "./checkoutModel.js";
import { describePurchaseLines, purchaseDraftFields, purchaseLineDraft, purchaseRequest, purchaseSubtotal } from "./purchaseModel.js";
import { scaledText } from "./catalogModel.js";

function DocumentFields({ draft, update, suppliers }) {
  const type = getPurchaseDocumentType(draft.documentTypeCode);
  return (
    <fieldset className="web-manage-fields">
      <legend>Comprobante</legend>
      <label>Proveedor
        <select required value={draft.supplierId} onChange={(event) => update("supplierId", event.target.value)}>
          <option value="">Elegí un proveedor</option>
          {draft.supplierId && !suppliers.some(({ id }) => id === draft.supplierId) &&
            <option value={draft.supplierId} disabled>Proveedor inactivo o no disponible</option>}
          {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
        </select>
      </label>
      <label>Tipo de comprobante
        <select value={type.code} onChange={(event) => update("documentTypeCode", event.target.value)}>
          {PURCHASE_DOCUMENT_TYPES.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}
        </select>
      </label>
      <label>Fecha del comprobante<input required type="date" value={draft.date}
        onChange={(event) => update("date", event.target.value)} /></label>
      {type.fiscal ? <>
        <label>Punto de venta<input required inputMode="numeric" maxLength={5} value={draft.pointOfSale}
          onChange={(event) => update("pointOfSale", event.target.value)} /></label>
        <label>Número<input required inputMode="numeric" maxLength={8} value={draft.documentNumber}
          onChange={(event) => update("documentNumber", event.target.value)} /></label>
      </> : <label>{type.code === "other" ? "Descripción" : "Referencia externa"}
        <input required maxLength={80} value={type.code === "other" ? draft.otherDescription : draft.externalReference}
          onChange={(event) => update(type.code === "other" ? "otherDescription" : "externalReference", event.target.value)} />
      </label>}
      <label>Total declarado (opcional)<input inputMode="decimal" value={draft.declaredTotal}
        onChange={(event) => update("declaredTotal", event.target.value)} /></label>
      <label>Nota (opcional)<input maxLength={500} value={draft.note} onChange={(event) => update("note", event.target.value)} /></label>
    </fieldset>
  );
}

const lineInputs = [
  ["quantity", "Cantidad", "Peso (kg)"], ["cost", "Costo de factura por unidad", "Costo de factura por kg"],
  ["discount", "Descuento del ítem"], ["gain", "Ganancia sobre costo (%)"],
];

function PurchaseLine({ line, products, selectedIds, update, remove }) {
  const selected = products.get(line.productId);
  return (
    <fieldset className="web-manage-fields web-purchase-line">
      <legend>Producto {line.number}</legend>
      <label>Producto
        <select required value={line.productId} onChange={(event) => update(purchaseLineDraft(products.get(event.target.value)))}>
          <option value="">Elegí un producto</option>
          {line.productId && !selected && <option value={line.productId} disabled>Producto inactivo o no disponible</option>}
          {Array.from(products.values(), (product) => (
            <option key={product.id} value={product.id} disabled={selectedIds.has(product.id) && product.id !== line.productId}>
              {product.name} · {product.code}
            </option>
          ))}
        </select>
      </label>
      {lineInputs.map(([key, label, weightLabel = label]) => (
        <label key={key}>{selected?.unit_type === "kg" ? weightLabel : label}
          <input inputMode="decimal" value={line[key]} disabled={!selected}
            onChange={(event) => update({ [key]: event.target.value })} />
        </label>
      ))}
      <aside className="web-amount-preview">
        <span>Subtotal · Nuevo precio</span>
        <output>{line.calculated ? `${formatMoney(line.calculated.subtotal)} · ${formatMoney(line.calculated.price)}` : "—"}</output>
        {line.calculated && <small>Último costo efectivo $ {scaledText(line.calculated.lastCost, 1000000, 2)}</small>}
      </aside>
      {line.productId && line.error && <small className="web-error">{line.error}</small>}
      <button type="button" className="web-quiet" onClick={remove}>Quitar producto {line.number}</button>
    </fieldset>
  );
}

function newLine() {
  return { ...purchaseLineDraft(), id: crypto.randomUUID() };
}

export function PurchaseForm({ products, suppliers, saved, saving, onDirty, onSave, onSubmit }) {
  const [initial] = useState(() => purchaseDraftFields(saved));
  const [draft, setDraft] = useState(initial.document);
  const [lines, setLines] = useState(() => initial.lines.map((entry) => ({ ...entry, id: crypto.randomUUID() })));
  const [error, setError] = useState("");
  const form = { document: draft, lines: lines.map(({ id, ...entry }) => entry) };
  const dirty = JSON.stringify(form) !== JSON.stringify(purchaseDraftFields(saved));
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const described = describePurchaseLines(lines, products).map((line, index) => ({ ...line, number: index + 1 }));
  let total;
  const hasSupplier = suppliers.some(({ id }) => id === draft.supplierId);
  if (described.length && described.every((line) => line.calculated)) {
    try {
      total = purchaseSubtotal(described);
    } catch {
      total = undefined;
    }
  }

  function submit(event) {
    event.preventDefault();
    if (saving || total == null || !hasSupplier) return;
    try {
      const request = purchaseRequest(crypto.randomUUID(), draft, described);
      setError("");
      onSubmit(request);
    } catch (failure) {
      setError(failure.message);
    }
  }

  return (
    <form className="web-manage-form" onSubmit={submit}>
      <DocumentFields draft={draft} suppliers={suppliers} update={(field, value) => {
        setError("");
        setDraft({ ...draft, [field]: value });
      }} />
      {described.map((line) => (
        <PurchaseLine key={line.id} line={line} products={products} selectedIds={new Set(lines.map(({ productId }) => productId))}
          update={(change) => { setError(""); setLines(lines.map((entry) => entry.id === line.id ? { ...entry, ...change } : entry)); }}
          remove={() => { setError(""); setLines(lines.filter(({ id }) => id !== line.id)); }} />
      ))}
      <button type="button" className="web-quiet" disabled={lines.length >= Math.min(products.size, 500)}
        onClick={() => setLines([...lines, newLine()])}>Agregar producto</button>
      {error && <p className="web-error" role="alert">{error}</p>}
      <div className="web-charge">
        <div><span>Total de la compra</span><strong>{total == null ? "—" : formatMoney(total)}</strong></div>
        <button className="web-primary" disabled={saving || total == null || !hasSupplier}>Confirmar compra de prueba</button>
      </div>
      <button type="button" className="web-quiet" disabled={saving || !dirty} onClick={() => onSave(form)}>
        {saving ? "Guardando borrador…" : "Guardar borrador"}
      </button>
    </form>
  );
}
