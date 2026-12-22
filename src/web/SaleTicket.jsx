import { CheckCircle, Minus, Plus, Trash } from "@phosphor-icons/react";
import { formatMoney, stepTicketQuantity } from "./checkoutModel.js";
import { saleNumber } from "./openSales.js";

function TicketQuantity({ line, update, remove, focus, disabled }) {
  const { id, name, unitType, quantity, item, error } = line;
  const description = unitType === "kg" ? "Peso (kg)" : "Cantidad";
  return (
    <div className="web-ticket-quantity">
      <button type="button" aria-label={`Disminuir ${name}`} disabled={disabled || !item}
        onClick={() => {
          const next = stepTicketQuantity(item.milli, unitType, -1);
          if (next === null) remove(id);
          else update(id, next);
        }}><Minus size={14} weight="bold" aria-hidden="true" /></button>
      <input id={`quantity-${id}`} inputMode={unitType === "kg" ? "decimal" : "numeric"} value={quantity}
        data-quantity-id={id} disabled={disabled} ref={focus ? (element) => {
          element?.focus();
          element?.setSelectionRange(element.value.length, element.value.length);
        } : undefined}
        aria-label={`${description} · ${name}`} aria-invalid={!!error}
        aria-describedby={error ? `error-${id}` : undefined} onChange={(event) => update(id, event.target.value)} />
      <button type="button" aria-label={`Aumentar ${name}`} disabled={disabled || (!item && quantity !== "")}
        onClick={() => update(id, stepTicketQuantity(item?.milli ?? 0, unitType, 1))}><Plus size={14} weight="bold" aria-hidden="true" /></button>
      <span className="cashier-line-unit" aria-hidden="true">{unitType === "kg" ? "kg" : "u."}</span>
    </div>
  );
}

// The ticket on the sign: each line with its amount, the list price struck through and the promotion in gold.
export function SaleTicket({ sale, lines, update, remove, quantityFocus, disabled, storageError }) {
  return (
    <section className="cashier-ticket" aria-labelledby="ticket-title">
      <header className="cashier-ticket-header">
        <h2 id="ticket-title">Venta <strong>{saleNumber(sale)}</strong></h2>
        {!storageError && <span className="cashier-saved"><CheckCircle size={16} weight="fill" aria-hidden="true" /> Guardado</span>}
      </header>
      {storageError && <p className="web-error" role="alert">No se pueden guardar ventas abiertas en esta pestaña.</p>}
      {lines.length ? (
        <ul className="cashier-lines" aria-label="Productos de la venta">
          {lines.map((line) => (
            <li key={line.id}>
              <strong className="cashier-line-name">{line.name}</strong>
              <strong className="cashier-line-amount">{line.item ? formatMoney(line.item.subtotal) : "—"}</strong>
              <div className="cashier-line-edit">
                {line.unitType !== "variable" && <TicketQuantity line={line} update={update} remove={remove}
                  focus={quantityFocus === line.id} disabled={disabled} />}
                <button type="button" className="cashier-line-remove" aria-label={`Quitar ${line.name}`}
                  disabled={disabled} onClick={() => remove(line.id)}><Trash size={17} aria-hidden="true" /></button>
              </div>
              {line.item?.discount > 0 && <s className="cashier-line-gross">{formatMoney(line.item.gross)}</s>}
              {line.item?.discount > 0 && <small className="cashier-promotion">{line.item.promotion.name} · −{formatMoney(line.item.discount)}</small>}
              {line.error && <small className="cashier-line-error" id={`error-${line.id}`}>{line.error}</small>}
            </li>
          ))}
        </ul>
      ) : <p className="cashier-empty">La venta está vacía</p>}
    </section>
  );
}
