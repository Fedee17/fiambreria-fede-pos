import { useEffect, useMemo, useRef, useState } from "react";
import { Barcode, CheckCircle, CreditCard, CurrencyDollar, Money, X } from "@phosphor-icons/react";
import { buildCombinedPaymentPlan, buildSinglePaymentPlan, centsToMoney, moneyToCents, optionalMoneyToCents, PAYMENT_METHODS } from "./data/paymentLogic.js";

const money = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2 });
const paymentIcons = { cash: Money, transfer: CurrencyDollar, debit: CreditCard, credit: CreditCard, qr: Barcode };
const paymentMethods = PAYMENT_METHODS.map((method) => ({ ...method, icon: paymentIcons[method.key] }));

export const defaultPaymentDraft = { mode: "method", selectedMethod: null, firstMethod: "cash", secondMethod: "transfer", firstAmount: "", cashReceived: "" };

function centsLabel(cents) {
  return money.format(centsToMoney(cents));
}

function methodName(method) {
  return paymentMethods.find((item) => item.key === method)?.label ?? method;
}

export function PaymentModal({ subtotal, subtotalInCents, onClose, onComplete, draftState, onDraftChange }) {
  const modalRef = useRef(null);
  const firstButtonRef = useRef(null);
  const [mode, setMode] = useState(draftState?.mode ?? "method");
  const [selectedMethod, setSelectedMethod] = useState(draftState?.selectedMethod ?? null);
  const [firstMethod, setFirstMethod] = useState(draftState?.firstMethod ?? "cash");
  const [secondMethod, setSecondMethod] = useState(draftState?.secondMethod ?? "transfer");
  const [firstAmount, setFirstAmount] = useState(draftState?.firstAmount ?? "");
  const [cashReceived, setCashReceived] = useState(draftState?.cashReceived ?? "");
  const subtotalCents = useMemo(() => subtotalInCents ?? moneyToCents(subtotal, "subtotal"), [subtotal, subtotalInCents]);
  const includesCash = mode === "single" && selectedMethod === "cash";
  const cashReceivedCents = useMemo(() => {
    if (!includesCash) return null;
    try {
      return optionalMoneyToCents(cashReceived, "dinero recibido") ?? 0;
    } catch {
      return null;
    }
  }, [cashReceived, includesCash]);

  const paymentState = useMemo(() => {
    try {
      if (mode === "single" && selectedMethod) {
        return { plan: buildSinglePaymentPlan({ subtotalCents, method: selectedMethod, cashReceivedCents }), error: "" };
      }
      if (mode === "combined") {
        const firstAmountCents = optionalMoneyToCents(firstAmount, "primer importe");
        if (firstAmountCents == null) return { plan: null, error: "Ingresá el importe del primer medio." };
        return { plan: buildCombinedPaymentPlan({ subtotalCents, firstMethod, secondMethod, firstAmountCents }), error: "" };
      }
      return { plan: null, error: "" };
    } catch (error) {
      return { plan: null, error: error?.message ?? "Revisá los importes ingresados." };
    }
  }, [cashReceivedCents, firstAmount, firstMethod, mode, secondMethod, selectedMethod, subtotalCents]);

  const plan = paymentState.plan;
  const firstAmountCents = useMemo(() => {
    try {
      return optionalMoneyToCents(firstAmount, "primer importe");
    } catch {
      return null;
    }
  }, [firstAmount]);
  const secondAmountCents = mode === "combined" && firstAmountCents != null ? subtotalCents - firstAmountCents : null;
  const cashPayment = plan?.payments.find((payment) => payment.method === "cash");
  const cashError = includesCash && cashReceivedCents == null ? "Ingresá un importe válido." : "";

  useEffect(() => {
    firstButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    onDraftChange({ mode, selectedMethod, firstMethod, secondMethod, firstAmount, cashReceived });
  }, [mode, selectedMethod, firstMethod, secondMethod, firstAmount, cashReceived, onDraftChange]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab" || !modalRef.current) return;
      const focusable = Array.from(modalRef.current.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled)"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const chooseMethod = (key) => {
    setSelectedMethod(key);
    setMode("single");
    setCashReceived("");
  };

  const startCombined = () => {
    setMode("combined");
    setSelectedMethod(null);
  };

  const submitPayment = (event) => {
    event.preventDefault();
    if (!plan || cashError) return;
    onComplete({ ...plan, draftState: { mode, selectedMethod, firstMethod, secondMethod, firstAmount, cashReceived } });
  };

  const renderPaymentCard = (payment) => {
    const adjustmentLabel = payment.adjustmentCents < 0 ? "Descuento" : "Recargo";
    return (
      <article className="payment-card" key={payment.method}>
        <strong>{methodName(payment.method)}</strong>
        <div><span>Parte de la compra</span><b>{centsLabel(payment.baseAmountCents)}</b></div>
        {payment.adjustmentCents !== 0 && <div className={payment.adjustmentCents < 0 ? "discount-row" : "surcharge-row"}><span>{adjustmentLabel}</span><b>{payment.adjustmentCents < 0 ? "-" : "+"} {centsLabel(Math.abs(payment.adjustmentCents))}</b></div>}
        <div><span>A cobrar</span><b>{centsLabel(payment.payableAmountCents)}</b></div>
      </article>
    );
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section ref={modalRef} className="payment-modal" role="dialog" aria-modal="true" aria-labelledby="payment-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">Finalizar venta</span>
            <h2 id="payment-title">Elegí cómo paga el cliente</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Cerrar"><X size={22} /></button>
        </div>

        {mode === "method" && (
          <>
            <div className="quick-payments" aria-label="Elegir método de pago">
              {paymentMethods.map(({ key, label, icon: Icon }, index) => (
                <button ref={index === 0 ? firstButtonRef : null} key={key} type="button" onClick={() => chooseMethod(key)}>
                  <Icon size={24} /> {label}
                </button>
              ))}
            </div>
            <button className="combined-toggle" type="button" onClick={startCombined}>Pago combinado</button>
          </>
        )}

        {mode === "single" && selectedMethod && (
          <form className="payment-flow" onSubmit={submitPayment}>
            <div className="payment-flow-body">
              <div className="method-panel">
                <button className="back-link" type="button" onClick={() => { setMode("method"); setSelectedMethod(null); }}>Cambiar método</button>
                <strong>{methodName(selectedMethod)}</strong>
              </div>
              {plan?.payments.map(renderPaymentCard)}
              {selectedMethod === "cash" && (
                <label className="payment-field">
                  <span>Dinero recibido</span>
                  <div className="amount-input"><span>$</span><input autoFocus inputMode="decimal" value={cashReceived} onChange={(event) => setCashReceived(event.target.value)} /></div>
                  {cashError && <small className="field-error" role="alert">{cashError}</small>}
                </label>
              )}
              {paymentState.error && <p className="allocation-warning" role="alert">{paymentState.error}</p>}
            </div>
            <div className="payment-modal-footer">
              <PaymentSummary plan={plan} cashPayment={cashPayment} />
              <button className="confirm-payment" disabled={!plan || Boolean(cashError)} type="submit">
                <CheckCircle size={23} weight="fill" /> Cobrar {plan ? centsLabel(plan.totalCents) : centsLabel(subtotalCents)}
              </button>
            </div>
          </form>
        )}

        {mode === "combined" && (
          <form className="payment-flow" onSubmit={submitPayment}>
            <div className="payment-flow-body">
              <button className="back-link" type="button" onClick={() => setMode("method")}>Volver a métodos simples</button>
              <div className="combined-builder">
                <label>
                  <span>Primer medio</span>
                  <select value={firstMethod} onChange={(event) => setFirstMethod(event.target.value)}>
                    {paymentMethods.map((method) => <option key={method.key} value={method.key}>{method.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>Segundo medio</span>
                  <select value={secondMethod} onChange={(event) => setSecondMethod(event.target.value)}>
                    {paymentMethods.map((method) => <option key={method.key} value={method.key}>{method.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>Parte de la compra del primer medio</span>
                  <div className="amount-input"><span>$</span><input autoFocus inputMode="decimal" value={firstAmount} onChange={(event) => setFirstAmount(event.target.value)} /></div>
                </label>
                <label>
                  <span>Parte de la compra del segundo medio</span>
                  <div className="amount-input"><span>$</span><input readOnly value={secondAmountCents != null && secondAmountCents > 0 ? centsToMoney(secondAmountCents).toFixed(2) : ""} /></div>
                </label>
              </div>
              {plan?.payments.map(renderPaymentCard)}
              {paymentState.error && <p className="allocation-warning" role="alert">{paymentState.error}</p>}
            </div>
            <div className="payment-modal-footer">
              <PaymentSummary plan={plan} cashPayment={cashPayment} />
              <button className="confirm-payment" disabled={!plan || Boolean(cashError)} type="submit">
                <CheckCircle size={23} weight="fill" /> Cobrar {plan ? centsLabel(plan.totalCents) : centsLabel(subtotalCents)}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

function PaymentSummary({ plan, cashPayment }) {
  if (!plan) return null;
  return (
    <div className="payment-summary compact-summary">
      <div><span>Subtotal original</span><strong>{centsLabel(plan.subtotalCents)}</strong></div>
      {plan.discountCents > 0 && <div className="discount-row"><span>Descuento efectivo/transferencia</span><strong>- {centsLabel(plan.discountCents)}</strong></div>}
      {plan.surchargeCents > 0 && <div className="surcharge-row"><span>Recargo crédito</span><strong>+ {centsLabel(plan.surchargeCents)}</strong></div>}
      {plan.payments.map((payment) => <div key={payment.method}><span>{payment.label}</span><strong>{centsLabel(payment.payableAmountCents)}</strong></div>)}
      {cashPayment?.receivedAmountCents != null && <div><span>Dinero recibido</span><strong>{centsLabel(cashPayment.receivedAmountCents)}</strong></div>}
      {cashPayment?.changeCents != null && <div><span>Vuelto</span><strong>{centsLabel(Math.max(0, cashPayment.changeCents))}</strong></div>}
      <div className="modal-total"><span>Total final</span><strong>{centsLabel(plan.totalCents)}</strong></div>
    </div>
  );
}
