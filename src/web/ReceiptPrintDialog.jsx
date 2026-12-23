import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PAYMENT_METHOD_LABELS } from "../data/paymentLogic.js";
import { businessDateTime, formatMoney, formatQuantity } from "./checkoutModel.js";
import { saleNumber } from "./openSales.js";
import { getRealSaleHistory, getTestSaleHistory } from "./supabase.js";
import "./receiptPrint.css";
import "./cashDialogs.css";


function PrintedReceipt({ sale, realSale }) {
  return (
    <article className="paper-ticket">
      <header>
        <strong>Fiambrería Fede</strong>
        <p>{realSale ? "Ticket no fiscal" : "Ticket no fiscal de prueba"}</p>
        <p>{sale.sale_number && <>{saleNumber({ number: sale.sale_number })} · </>}{businessDateTime.format(new Date(sale.created_at))}</p>
      </header>
      <ul>
        {sale.items.map((item, index) => (
          <li key={index}>
            <span>{item.name}{item.unit_type !== "variable" && <small>
              {formatQuantity(item.quantity_milli)} {item.unit_type === "kg" ? "kg" : "u."}
            </small>}{item.discount_cents > 0 && <small>{item.promotion_name} −{formatMoney(item.discount_cents)}</small>}</span>
            <span>{formatMoney(item.subtotal_cents)}</span>
          </li>
        ))}
      </ul>
      <dl>
        <div className="paper-ticket-total"><dt>Total</dt><dd>{formatMoney(sale.total_cents)}</dd></div>
        {sale.payments.map((pay) => (
          <div key={pay.method}><dt>{PAYMENT_METHOD_LABELS[pay.method]}</dt><dd>{formatMoney(pay.payable_cents)}</dd></div>
        ))}
        {sale.cash_received_cents != null && <>
          <div><dt>Recibido</dt><dd>{formatMoney(sale.cash_received_cents)}</dd></div>
          <div><dt>Vuelto</dt><dd>{formatMoney(sale.change_cents)}</dd></div>
        </>}
      </dl>
    </article>
  );
}

export function ReceiptPrintDialog({ client, receipt, onClose }) {
  const dialog = useRef(null);
  const autoPrint = useRef(false);
  const titleId = useId();
  const [sale, setSale] = useState(receipt.sale ?? null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    if (receipt.sale) return;
    const controller = new AbortController();
    async function load() {
      try {
        const loadHistory = receipt.real_sale ? getRealSaleHistory : getTestSaleHistory;
        const sales = await loadHistory(client, receipt.id, controller.signal);
        const confirmedSale = sales.find(({ id }) => id === receipt.id);
        if (!confirmedSale) throw new Error();
        if (!controller.signal.aborted) setSale(confirmedSale);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt, client, receipt.id, receipt.real_sale, receipt.sale]);

  useEffect(() => {
    if (!sale || autoPrint.current) return;
    const frame = requestAnimationFrame(() => {
      autoPrint.current = true;
      window.print();
    });
    return () => cancelAnimationFrame(frame);
  }, [sale]);

  function close() {
    dialog.current.close();
    onClose();
  }

  return createPortal(
    <dialog ref={dialog} className="web-card receipt-print-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <h2 id={titleId}>Ticket común</h2>
      {sale ? <PrintedReceipt sale={sale} realSale={receipt.real_sale} />
        : error ? <p role="alert">La venta se registró. No se pudo cargar el ticket.</p>
          : <p role="status">Preparando ticket…</p>}
      <div className="receipt-print-actions">
        <button type="button" className="web-quiet" onClick={close}>Volver a Caja</button>
        {sale && <button type="button" className="web-primary" onClick={() => window.print()}>Imprimir</button>}
        {error && <button type="button" className="web-primary"
          onClick={() => { setError(false); setAttempt(attempt + 1); }}>Reintentar carga</button>}
      </div>
    </dialog>,
    document.body,
  );
}
