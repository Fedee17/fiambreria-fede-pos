import { Trash, User } from "@phosphor-icons/react";
import { ownerName } from "../data/cashierOwners.js";
import { formatMoney } from "./checkoutModel.js";
import { saleNumber, saleTime } from "./openSales.js";

export function OpenSales({ drafts, activeId, totalFor, onResume, onDiscard, pendingId, disabled, headingRef }) {
  return (
    <section className="web-open-sales cashier-open-sales" aria-labelledby="open-sales-title">
      <header>
        <h2 id="open-sales-title" ref={headingRef} tabIndex={-1} aria-keyshortcuts="F3">Ventas abiertas</h2>
      </header>
      {!drafts.length && <p>Sin ventas abiertas.</p>}
      <ul className="cashier-sale-cards">
        {drafts.map((draft) => {
          const current = draft.id === activeId;
          const total = totalFor(draft);
          const number = saleNumber(draft);
          return (
            <li key={draft.id} className={current ? "cashier-sale-current" : undefined}>
              <button type="button" className="cashier-sale-select" aria-current={current ? "true" : undefined}
                aria-label={`${current ? "Venta actual" : "Retomar venta"} ${number}`}
                disabled={disabled} onClick={() => onResume(draft.id)}>
                <strong>{number}</strong>
                <span><User size={16} aria-hidden="true" /> {ownerName(draft.ownerSlot)}</span>
                <span className="cashier-sale-meta"><span>{saleTime(draft)}</span>
                  <strong>{total == null ? "—" : formatMoney(total)}</strong></span>
              </button>
              <button type="button" className="web-remove cashier-icon-button cashier-sale-discard"
                aria-label={`Descartar borrador ${number}`} disabled={disabled || draft.id === pendingId}
                onClick={() => onDiscard(draft)}><Trash size={17} aria-hidden="true" /></button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
