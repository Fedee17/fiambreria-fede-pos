import { useLayoutEffect, useRef } from "react";
import { Minus, Plus, Trash } from "@phosphor-icons/react";
import { formatMoney, formatQuantity, stepTicketQuantity } from "./checkoutModel.js";
import { saleNumber } from "./openSales.js";

function TicketQuantity({ line, update, remove, focus, onDone, disabled }) {
  const { id, name, unitType, quantity, item, error } = line;
  const description = unitType === "kg" ? "Peso (kg)" : "Cantidad";
  return (
    <div className="cashier-quantity">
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
        aria-describedby={error ? `error-${id}` : undefined} onChange={(event) => update(id, event.target.value)}
        onKeyDown={(event) => {
          // The reader also ends with Enter: a code it took is already prevented.
          if (event.key === "Enter" && !event.defaultPrevented && item) onDone();
        }} />
      <span aria-hidden="true">{unitType === "kg" ? "kg" : "u."}</span>
      <button type="button" aria-label={`Aumentar ${name}`} disabled={disabled || (!item && quantity !== "")}
        onClick={() => update(id, stepTicketQuantity(item?.milli ?? 0, unitType, 1))}><Plus size={14} weight="bold" aria-hidden="true" /></button>
    </div>
  );
}

// The ticket: one row per line, with whatever needs attention under its name.
export function SaleTicket({ sale, lines, update, remove, quantityFocus, onQuantityDone, onPark, disabled, storageError }) {
  const list = useRef(null);
  const shown = useRef({ sale: sale.id, count: lines.length });

  // A long ticket scrolls to the line just added, and a warning below never covers the one being typed.
  useLayoutEffect(() => {
    const added = shown.current.sale === sale.id && lines.length > shown.current.count;
    shown.current = { sale: sale.id, count: lines.length };
    const line = list.current?.querySelector("li:has(input:focus)") ?? (added ? list.current?.lastElementChild : null);
    line?.scrollIntoView({ block: "nearest" });
  }, [sale.id, lines]);

  return (
    <section className="cashier-ticket" aria-labelledby="ticket-title">
      <header className="cashier-ticket-header">
        <h2 id="ticket-title">Venta {saleNumber(sale)}</h2>
        {lines.length > 0 && <button className="cashier-link" type="button" onClick={onPark} aria-keyshortcuts="F2"
          disabled={storageError}>Guardar y abrir otra venta <kbd>F2</kbd></button>}
      </header>
      {storageError && <p className="web-error" role="alert">No se pueden guardar ventas abiertas en esta pestaña.</p>}
      {lines.length ? (
        <ul className="cashier-lines" aria-label="Productos de la venta" ref={list}>
          {lines.map((line) => (
            <li key={line.id}>
              <div className="cashier-line-name">
                <strong>{line.name}</strong>
                {line.item?.discount > 0 && <small>{line.item.promotion.name} · −{formatMoney(line.item.discount)}</small>}
                {line.item?.insufficient && <small className="cashier-line-alert">Stock insuficiente · disponible {formatQuantity(line.item.product.stock_milli)}</small>}
                {line.error && <small className="cashier-line-alert" id={`error-${line.id}`}>{line.error}</small>}
              </div>
              {line.unitType !== "variable" && <TicketQuantity line={line} update={update} remove={remove}
                focus={quantityFocus === line.id} onDone={onQuantityDone} disabled={disabled} />}
              <div className="cashier-line-amount">
                <strong>{line.item ? formatMoney(line.item.subtotal) : "—"}</strong>
                {line.item?.discount > 0 && <s>{formatMoney(line.item.gross)}</s>}
              </div>
              <button type="button" className="cashier-line-remove" aria-label={`Quitar ${line.name}`}
                disabled={disabled} onClick={() => remove(line.id)}><Trash size={17} aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      ) : <p className="cashier-empty">La venta está vacía</p>}
    </section>
  );
}
