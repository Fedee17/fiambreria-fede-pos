export function OpenSales({ parked, onResume, disabled, headingRef }) {
  return (
    <section className="web-card web-open-sales" aria-labelledby="open-sales-title">
      <h2 id="open-sales-title" ref={headingRef} tabIndex={-1} aria-keyshortcuts="F3">Ventas abiertas <kbd>F3</kbd></h2>
      {parked.length ? <ul className="web-products">
        {parked.map((draft, index) => (
          <li key={draft.id}>
            <button type="button" disabled={disabled} onClick={() => onResume(draft.id)}>
              <span><strong>{draft.reference.trim() || `Venta abierta ${parked.length - index}`}</strong>
                <small>{draft.rows.length} {draft.rows.length === 1 ? "ítem" : "ítems"}</small>
              </span>
              <span>Retomar</span>
            </button>
          </li>
        ))}
      </ul> : <p className="web-muted">Las ventas que guardes aparecerán acá.</p>}
    </section>
  );
}
