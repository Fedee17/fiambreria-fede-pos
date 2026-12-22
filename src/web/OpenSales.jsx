import { X } from "@phosphor-icons/react";
import { ownerName } from "../data/cashierOwners.js";
import { formatMoney } from "./checkoutModel.js";
import { saleNumber, saleTime } from "./openSales.js";

// The open sales as a row of pills at the foot of Caja; the current one in ink.
export function OpenSales({ drafts, activeId, totalFor, onResume, onDiscard, pendingId, disabled, headingRef }) {
  return (
    <section className="cashier-open-sales" aria-labelledby="open-sales-title">
      <h2 id="open-sales-title" ref={headingRef} tabIndex={-1} aria-keyshortcuts="F3">Abiertas</h2>
      {drafts.length ? <ul className="cashier-sale-pills">
        {drafts.map((draft) => {
          const current = draft.id === activeId;
          const total = totalFor(draft);
          const number = saleNumber(draft);
          return (
            <li key={draft.id} className={current ? "cashier-sale-current" : undefined}>
              <button type="button" className="cashier-sale-select" aria-current={current ? "true" : undefined}
                aria-label={`${current ? "Venta actual" : "Retomar venta"} ${number}`} title={saleTime(draft) ?? undefined}
                disabled={disabled} onClick={() => onResume(draft.id)}>
                <strong>{number}</strong> {ownerName(draft.ownerSlot)} · {total == null ? "—" : formatMoney(total)}
              </button>
              <button type="button" className="cashier-sale-discard"
                aria-label={`Descartar borrador ${number}`} disabled={disabled || draft.id === pendingId}
                onClick={() => onDiscard(draft)}><X size={14} weight="bold" aria-hidden="true" /></button>
            </li>
          );
        })}
      </ul> : <p>Sin ventas abiertas</p>}
    </section>
  );
}
