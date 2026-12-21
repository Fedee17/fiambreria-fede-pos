import { CheckCircle, Package, Trash } from "@phosphor-icons/react";
import { formatMoney, stepTicketQuantity } from "./checkoutModel.js";
import { saleNumber } from "./openSales.js";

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
      <input id={`quantity-${id}`} inputMode={unitType === "kg" ? "decimal" : "numeric"} value={quantity}
        data-quantity-id={id} disabled={disabled} ref={focus ? (element) => {
          element?.focus();
          element?.setSelectionRange(element.value.length, element.value.length);
        } : undefined}
        aria-label={`${description} · ${name}`} aria-invalid={!!error}
        aria-describedby={error ? `error-${id}` : undefined} onChange={(event) => update(id, event.target.value)} />
      <button type="button" className="web-quiet" aria-label={`Aumentar ${name}`} disabled={disabled || (!item && quantity !== "")}
        onClick={() => update(id, stepTicketQuantity(item?.milli ?? 0, unitType, 1))}>+</button>
    </div>
  );
}

export function SaleTicket({ sale, lines, update, remove, quantityFocus, disabled, storageError }) {
  return (
    <section className="cashier-ticket" aria-labelledby="ticket-title">
      <header className="cashier-ticket-header">
        <div className="cashier-ticket-heading">
          <h2 id="ticket-title">Venta actual</h2>
          <strong>{saleNumber(sale)}</strong>
        </div>
        {!storageError && <span className="cashier-saved"><CheckCircle size={17} weight="fill" aria-hidden="true" /> Guardado</span>}
      </header>
      {storageError && <p className="web-error cashier-ticket-error" role="alert">No se pueden guardar ventas abiertas en esta pestaña.</p>}
      {lines.length ? <><div className="cashier-ticket-body">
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
                  {line.item?.discount > 0 && <small className="cashier-promotion">{line.item.promotion.name} · −{formatMoney(line.item.discount)}</small>}
                  {line.error && <small className="web-error" id={`error-${line.id}`}>{line.error}</small>}
                </th>
                <td>{line.unitType === "variable" ? "—" : <TicketQuantity line={line} update={update} remove={remove}
                  focus={quantityFocus === line.id} disabled={disabled} />}</td>
                <td>{line.item && line.unitType !== "variable" ? <>
                  <span className="cashier-money">{formatMoney(line.item.product.price_cents)}</span>
                  {line.unitType === "kg" && <small className="web-muted">por kg</small>}
                </> : "—"}</td>
                <td>{line.item?.discount > 0 && <s className="cashier-money web-muted">{formatMoney(line.item.gross)}</s>}
                  <strong className="cashier-money">{line.item ? formatMoney(line.item.subtotal) : "—"}</strong></td>
                <td><button type="button" className="web-remove cashier-icon-button" aria-label={`Quitar ${line.name}`}
                  disabled={disabled} onClick={() => remove(line.id)}><Trash size={18} aria-hidden="true" /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer className="cashier-ticket-footer">{lines.length} {lines.length === 1 ? "ítem" : "ítems"}</footer></>
        : <div className="cashier-empty">
          <Package size={26} aria-hidden="true" />
          <strong>La venta está vacía</strong>
        </div>}
    </section>
  );
}
