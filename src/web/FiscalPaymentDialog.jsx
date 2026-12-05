import { useId, useLayoutEffect, useRef, useState } from "react";
import { Receipt, X } from "@phosphor-icons/react";
import { formatMoney } from "./checkoutModel.js";

export function FiscalPaymentDialog({ totalCents, onBackToPayment, onConfirmInternalSale }) {
  const dialog = useRef(null);
  const heading = useRef(null);
  const titleId = useId();
  const [invoiceOpen, setInvoiceOpen] = useState(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  useLayoutEffect(() => heading.current?.focus(), [invoiceOpen]);

  const back = invoiceOpen ? () => setInvoiceOpen(false) : onBackToPayment;
  const backLabel = invoiceOpen ? "Volver a elegir cómo facturar" : "Volver al pago";

  return (
    <dialog ref={dialog} className="payment-modal compact-payment-dialog fiscal-payment-dialog"
      aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); back(); }}>
      <header className="modal-header">
        <h2 id={titleId} ref={heading} tabIndex={-1}>{invoiceOpen ? "Factura electrónica A o B" : "Elegí cómo facturar"}</h2>
        <button type="button" className="icon-button" aria-label={backLabel} onClick={back}><X size={22} aria-hidden="true" /></button>
      </header>
      <dl className="compact-payment-summary">
        <div className="compact-payment-total"><dt>Total a cobrar</dt><dd>{formatMoney(totalCents)}</dd></div>
      </dl>
      {invoiceOpen ? (
        <div className="fiscal-invoice-draft">
          <label>Tipo de comprobante
            <select defaultValue="">
              <option value="" disabled>Elegí A o B</option>
              <option value="A">Factura A</option>
              <option value="B">Factura B</option>
            </select>
          </label>
          <p className="web-warning">La emisión web está pendiente de habilitación. La venta sigue abierta.</p>
        </div>
      ) : (
        <div className="fiscal-payment-actions">
          <button type="button" className="confirm-payment" onClick={() => setInvoiceOpen(true)}>
            <Receipt size={22} aria-hidden="true" /> Facturar
          </button>
          <button type="button" onClick={onConfirmInternalSale}>Botón 2</button>
        </div>
      )}
    </dialog>
  );
}
