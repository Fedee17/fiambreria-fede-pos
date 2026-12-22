import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { formatMoney } from "./checkoutModel.js";
import "./receiptPrint.css";

// Shelf label for the gondola: product name and its current price in Caja, on the ticket printer.
export function ShelfLabelDialog({ product, onClose }) {
  const titleId = useId();
  const dialog = useRef(null);

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
    const frame = requestAnimationFrame(() => window.print());
    return () => cancelAnimationFrame(frame);
  }, []);

  function close() {
    dialog.current.close();
    onClose();
  }

  return createPortal(
    <dialog ref={dialog} className="web-card receipt-print-dialog shelf-label-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <h2 id={titleId}>Etiqueta de góndola</h2>
      <article className="paper-ticket shelf-label">
        <p className="shelf-label-name">{product.name}</p>
        <p className="shelf-label-price">{formatMoney(product.price_cents)}</p>
        <p>{product.unit_type === "kg" ? "por kilo" : "por unidad"}</p>
      </article>
      <div className="receipt-print-actions">
        <button type="button" className="web-quiet" onClick={close}>Volver</button>
        <button type="button" className="web-primary" onClick={() => window.print()}>Imprimir</button>
      </div>
    </dialog>,
    document.body,
  );
}
