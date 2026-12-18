import { useId, useLayoutEffect, useRef, useState } from "react";
import { Printer, Receipt, X } from "@phosphor-icons/react";
import { formatMoney } from "./checkoutModel.js";

export function FiscalPaymentDialog({ totalCents, onBackToPayment, onConfirmInternalSale, onSimulateInvoice }) {
  const dialog = useRef(null);
  const heading = useRef(null);
  const titleId = useId();
  const [step, setStep] = useState("choice");
  const [invoiceType, setInvoiceType] = useState("");
  const titles = {
    choice: "Elegí cómo facturar",
    invoice: "Factura de prueba",
    internal: "Confirmá la venta",
  };

  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  useLayoutEffect(() => heading.current?.focus(), [step]);

  const back = step === "choice" ? onBackToPayment : () => setStep("choice");
  const backLabel = step === "choice" ? "Volver al pago" : "Volver a las opciones de venta";

  return (
    <dialog ref={dialog} className="payment-modal compact-payment-dialog fiscal-payment-dialog"
      aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); back(); }}>
      <header className="modal-header">
        <h2 id={titleId} ref={heading} tabIndex={-1}>{titles[step]}</h2>
        <button type="button" className="icon-button" aria-label={backLabel} onClick={back}><X size={22} aria-hidden="true" /></button>
      </header>
      <dl className="compact-payment-summary">
        <div className="compact-payment-total"><dt>Total a cobrar</dt><dd>{formatMoney(totalCents)}</dd></div>
      </dl>
      {step === "invoice" ? (
        <div className="fiscal-invoice-draft">
          <label>Tipo de comprobante
            <select value={invoiceType} onChange={(event) => setInvoiceType(event.target.value)}>
              <option value="" disabled>Elegí A o B</option>
              <option value="A">Factura A</option>
              <option value="B">Factura B</option>
            </select>
          </label>
          <button type="button" className="confirm-payment" disabled={!invoiceType}
            onClick={() => onSimulateInvoice(invoiceType === "A" ? 1 : 6)}>Simular factura</button>
        </div>
      ) : step === "internal" ? (
        <div className="fiscal-payment-actions">
          <button type="button" onClick={() => onConfirmInternalSale(false)}>Confirmar venta sin imprimir</button>
          <button type="button" className="confirm-payment" onClick={() => onConfirmInternalSale(true)}>
            <Printer size={22} aria-hidden="true" /> Confirmar e imprimir
          </button>
        </div>
      ) : (
        <div className="fiscal-payment-actions">
          {/* Without ARCA enabled the invoice option stays visible but cannot be chosen. */}
          <button type="button" className="confirm-payment" disabled={!onSimulateInvoice} onClick={() => setStep("invoice")}>
            <Receipt size={22} aria-hidden="true" /> Facturar
            {!onSimulateInvoice && <span className="web-badge">Pendiente</span>}
          </button>
          <button type="button" onClick={() => setStep("internal")}>Venta sin factura electrónica</button>
        </div>
      )}
    </dialog>
  );
}
