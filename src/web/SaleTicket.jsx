import { useLayoutEffect, useRef } from "react";
import { Minus, Plus, Trash } from "@phosphor-icons/react";
import { formatMoney, formatQuantity, stepTicketQuantity } from "./checkoutModel.js";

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
      <label>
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
      </label>
      <button type="button" aria-label={`Aumentar ${name}`} disabled={disabled || (!item && quantity !== "")}
        onClick={() => update(id, stepTicketQuantity(item?.milli ?? 0, unitType, 1))}><Plus size={14} weight="bold" aria-hidden="true" /></button>
    </div>
  );
}

// The cart: one row per line, to change it, with whatever needs attention under its name.
export function SaleTicket({ sale, lines, update, remove, quantityFocus, onQuantityDone, disabled, storageError }) {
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
        <h2 id="ticket-title">Carrito</h2>
        {lines.length > 0 && <span>{lines.length === 1 ? "1 producto" : `${lines.length} productos`}</span>}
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

// The detail of the sale beside the total, as the customer will be charged. Only to read: the cart is where it changes.
export function SaleDetail({ lines }) {
  const list = useRef(null);
  useLayoutEffect(() => { list.current?.scrollTo(0, list.current.scrollHeight); }, [lines.length]);
  return (
    <section className="cashier-detail" aria-labelledby="sale-detail-title">
      <h3 id="sale-detail-title">Detalle de la venta</h3>
      {lines.length ? <ul ref={list}>
        {lines.map(({ id, name, unitType, item }) => (
          <li key={id}>
            <span>{name}</span>
            <strong>{item ? formatMoney(item.subtotal) : "—"}</strong>
            {item && unitType !== "variable" && <small>{formatQuantity(item.milli)} {unitType === "kg" ? "kg" : "u."} × {formatMoney(item.product.price_cents)}</small>}
            {item?.discount > 0 && <small className="cashier-detail-discount">−{formatMoney(item.discount)}</small>}
          </li>
        ))}
      </ul> : <p>Todavía no cargaste productos</p>}
    </section>
  );
}
