import { CheckCircle, Package, Trash } from "@phosphor-icons/react";
import { formatMoney, stepTicketQuantity } from "./checkoutModel.js";
import { saleNumber, saleReferenceLimit } from "./openSales.js";

function TicketQuantity({ line, update, remove, focus, disabled }) {
  const { id, name, unitType, quantity, item, error } = line;
  const description = unitType === "kg" ? "Peso (kg)" : "Cantidad";
  return (
    <div className="web-ticket-quantity">
      <button type="button" className="web-quiet" aria-label={`Disminuir ${name}`} disabled={disabled || !item}
        onClick={() => {
          const next = stepTicketQuantity(item.milli, unitType, -1);
          if (next === null) remove(id);
          else update(id, next);
        }}>−</button>
      <input inputMode={unitType === "kg" ? "decimal" : "numeric"} value={quantity}
        ref={focus ? (element) => element?.focus() : undefined} disabled={disabled}
        aria-label={`${description} · ${name}`} aria-invalid={!!error}
        aria-describedby={error ? `error-${id}` : undefined} onChange={(event) => update(id, event.target.value)} />
      <button type="button" className="web-quiet" aria-label={`Aumentar ${name}`} disabled={disabled || (!item && quantity !== "")}
        onClick={() => update(id, stepTicketQuantity(item?.milli ?? 0, unitType, 1))}>+</button>
    </div>
  );
}

export function SaleTicket({ sale, lines, update, remove, updateReference, quantityFocus, disabled, storageError }) {
  return (
    <section className="cashier-ticket" aria-labelledby="ticket-title">
      <header className="cashier-ticket-header">
        <div className="cashier-ticket-heading">
          <h2 id="ticket-title">Venta actual</h2>
          <strong>{saleNumber(sale)}</strong>
        </div>
        <label className="cashier-reference">Referencia
          <input aria-label="Referencia de la venta" value={sale.reference} maxLength={saleReferenceLimit}
            placeholder="Cliente, pedido o seña" disabled={disabled} onChange={(event) => updateReference(event.target.value)} />
        </label>
        {!storageError && <span className="cashier-saved"><CheckCircle size={17} weight="fill" aria-hidden="true" /> Guardado</span>}
      </header>
      {storageError && <p className="web-error cashier-ticket-error" role="alert">No se pueden guardar ventas abiertas en esta pestaña.</p>}
      <div className="cashier-ticket-body">
        <table className="cashier-table" aria-label="Productos de la venta">
          <thead><tr>
            <th scope="col">#</th><th scope="col">Producto</th><th scope="col">Cantidad</th>
            <th scope="col">Precio</th><th scope="col">Importe</th><th scope="col"><span className="web-visually-hidden">Acciones</span></th>
          </tr></thead>
          <tbody>
            {lines.map((line, index) => (
              <tr key={line.id}>
                <td>{index + 1}</td>
                <th scope="row">{line.name}
                  {line.error && <small className="web-error" id={`error-${line.id}`}>{line.error}</small>}
                </th>
                <td><TicketQuantity line={line} update={update} remove={remove}
                  focus={quantityFocus === line.id} disabled={disabled} /></td>
                <td>{line.item ? `${formatMoney(line.item.product.price_cents)}${line.unitType === "kg" ? " / kg" : ""}` : "—"}</td>
                <td><strong>{line.item ? formatMoney(line.item.subtotal) : "—"}</strong></td>
                <td><button type="button" className="web-remove cashier-icon-button" aria-label={`Quitar ${line.name}`}
                  disabled={disabled} onClick={() => remove(line.id)}><Trash size={18} aria-hidden="true" /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!lines.length && <div className="cashier-empty">
          <Package size={44} aria-hidden="true" />
          <strong>La venta está vacía</strong>
        </div>}
      </div>
      <footer className="cashier-ticket-footer">{lines.length} {lines.length === 1 ? "ítem" : "ítems"}</footer>
    </section>
  );
}
