import { useEffect, useMemo, useRef, useState } from "react";
import { Barcode, CheckCircle, CreditCard, CurrencyDollar, Money, X } from "@phosphor-icons/react";
import { buildCombinedPaymentPlan, buildSinglePaymentPlan, centsToMoney, moneyToCents, optionalMoneyToCents, PAYMENT_METHODS } from "./data/paymentLogic.js";

const money = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2 });
const amount = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const paymentIcons = { cash: Money, transfer: CurrencyDollar, debit: CreditCard, credit: CreditCard, qr: Barcode };
const paymentMethods = PAYMENT_METHODS.map((method) => ({ ...method, icon: paymentIcons[method.key] }));

export const defaultPaymentDraft = { mode: "method", selectedMethod: null, firstMethod: "cash", secondMethod: "transfer", firstAmount: "", cashReceived: "" };

function centsLabel(cents) {
  return money.format(centsToMoney(cents));
}

function exactCash(subtotalCents) {
  return String(centsToMoney(buildSinglePaymentPlan({ subtotalCents, method: "cash" }).totalCents));
}

function methodName(method) {
  return paymentMethods.find((item) => item.key === method)?.label ?? method;
}

export function PaymentModal({ subtotal, subtotalInCents, onClose, onComplete, draftState, onDraftChange, compact = false }) {
  const modalRef = useRef(null);
  const firstButtonRef = useRef(null);
  const headingRef = useRef(null);
  const subtotalCents = useMemo(() => subtotalInCents ?? moneyToCents(subtotal, "subtotal"), [subtotal, subtotalInCents]);
  // Web checkout opens on cash with the exact amount, so F4 + Enter charges the most frequent case.
  const startsWithCash = compact && !draftState?.selectedMethod && (draftState?.mode ?? "method") === "method";
  const [mode, setMode] = useState(startsWithCash ? "single" : draftState?.mode ?? "method");
  const [selectedMethod, setSelectedMethod] = useState(startsWithCash ? "cash" : draftState?.selectedMethod ?? null);
  const [firstMethod, setFirstMethod] = useState(draftState?.firstMethod ?? "cash");
  const [secondMethod, setSecondMethod] = useState(draftState?.secondMethod ?? "transfer");
  const [firstAmount, setFirstAmount] = useState(draftState?.firstAmount ?? "");
  const [cashReceived, setCashReceived] = useState(startsWithCash ? exactCash(subtotalCents) : draftState?.cashReceived ?? "");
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
        if (firstAmountCents == null) return { plan: null, error: compact ? "" : "Ingresá el importe del primer medio." };
        return { plan: buildCombinedPaymentPlan({ subtotalCents, firstMethod, secondMethod, firstAmountCents }), error: "" };
      }
      return { plan: null, error: "" };
    } catch (error) {
      return { plan: null, error: error?.message ?? "Revisá los importes ingresados." };
    }
  }, [cashReceivedCents, compact, firstAmount, firstMethod, mode, secondMethod, selectedMethod, subtotalCents]);

  const plan = paymentState.plan;
  const displayPlan = compact && includesCash && !plan
    ? buildSinglePaymentPlan({ subtotalCents, method: selectedMethod })
    : plan;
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

  // Web: focus lands where Enter finishes the step (the amount to type, or Cobrar when there is none).
  useEffect(() => {
    if (!compact || mode === "method") {
      firstButtonRef.current?.focus();
      return;
    }
    const dialog = modalRef.current;
    const target = mode === "single" && selectedMethod !== "cash"
      ? dialog?.querySelector(".confirm-payment")
      : dialog?.querySelector(".amount-input input:not([readonly])");
    (target ?? headingRef.current)?.focus();
  }, [compact, compact ? mode : null, compact ? selectedMethod : null]);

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
      if (compact && (document.activeElement === headingRef.current || !modalRef.current.contains(document.activeElement))) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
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
  }, [compact, onClose]);

  const chooseMethod = (key) => {
    setSelectedMethod(key);
    setMode("single");
    setCashReceived(compact && key === "cash" ? exactCash(subtotalCents) : "");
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

  const changeMethod = () => {
    setMode("method");
    setSelectedMethod(null);
  };
  const heading = compact && mode !== "method"
    ? mode === "combined" ? "Pago combinado" : "Cobrar venta"
    : "Elegí cómo paga el cliente";
  const paymentAction = (
    <div className="payment-modal-footer">
      {!compact && <PaymentSummary plan={plan} cashPayment={cashPayment} />}
      <button className="confirm-payment" disabled={!plan || Boolean(cashError)} type="submit">
        <CheckCircle size={23} weight="fill" aria-hidden="true" /> Cobrar{!compact && ` ${centsLabel(plan?.totalCents ?? subtotalCents)}`}
      </button>
    </div>
  );

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section ref={modalRef} className={compact ? "payment-modal compact-payment-dialog" : "payment-modal"} role="dialog" aria-modal="true" aria-labelledby="payment-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            {!compact && <span className="eyebrow">Finalizar venta</span>}
            <h2 id="payment-title" ref={headingRef} tabIndex={compact ? -1 : undefined}>{heading}</h2>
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
              {compact ? <>
                <div className="compact-payment-method">
                  <strong>{methodName(selectedMethod)}</strong>
                  <button className="back-link" type="button" onClick={changeMethod}>Cambiar método</button>
                </div>
                <CompactPaymentSummary plan={displayPlan} />
                {includesCash && <CashFields received={cashReceived} onChange={setCashReceived} payment={cashError ? null : cashPayment}
                  error={cashError || paymentState.error} />}
              </> : <>
                <div className="method-panel">
                  <button className="back-link" type="button" onClick={changeMethod}>Cambiar método</button>
                  <strong>{methodName(selectedMethod)}</strong>
                </div>
                {plan?.payments.map(renderPaymentCard)}
                {includesCash && (
                  <label className="payment-field">
                    <span>Dinero recibido</span>
                    <div className="amount-input"><span>$</span><input autoFocus inputMode="decimal" value={cashReceived} onChange={(event) => setCashReceived(event.target.value)} /></div>
                    {cashError && <small className="field-error" role="alert">{cashError}</small>}
                  </label>
                )}
                {paymentState.error && <p className="allocation-warning" role="alert">{paymentState.error}</p>}
              </>}
            </div>
            {paymentAction}
          </form>
        )}

        {mode === "combined" && (
          <form className="payment-flow" onSubmit={submitPayment}>
            <div className="payment-flow-body">
              <button className="back-link" type="button" onClick={() => setMode("method")}>{compact ? "Cambiar método" : "Volver a métodos simples"}</button>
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
                  <span>{compact ? "Importe del primer medio" : "Parte de la compra del primer medio"}</span>
                  <div className="amount-input"><span>$</span><input autoFocus inputMode="decimal" value={firstAmount} onChange={(event) => setFirstAmount(event.target.value)} /></div>
                </label>
                <label>
                  <span>{compact ? "Resto para el segundo medio" : "Parte de la compra del segundo medio"}</span>
                  <div className="amount-input"><span>$</span><input readOnly value={secondAmountCents != null && secondAmountCents > 0 ? (compact ? amount.format(centsToMoney(secondAmountCents)) : centsToMoney(secondAmountCents).toFixed(2)) : ""} /></div>
                </label>
              </div>
              {compact ? <CompactPaymentSummary plan={plan} combined /> : plan?.payments.map(renderPaymentCard)}
              {paymentState.error && <p className="allocation-warning" role="alert">{paymentState.error}</p>}
            </div>
            {paymentAction}
          </form>
        )}
      </section>
    </div>
  );
}

function CashFields({ received, onChange, payment, error }) {
  return <>
    <div className="compact-cash">
      <label className="payment-field">
        <span>Dinero recibido</span>
        <span className="amount-input">
          <span aria-hidden="true">$</span>
          <input autoFocus inputMode="decimal" value={received}
            onFocus={(event) => event.target.select()} onChange={(event) => onChange(event.target.value)}
            aria-invalid={Boolean(error)} aria-describedby={error ? "cash-amount-error" : undefined} />
        </span>
      </label>
      <div className="compact-change">
        <span id="cash-change-label">Vuelto</span>
        <output aria-labelledby="cash-change-label">{payment ? centsLabel(payment.changeCents) : "—"}</output>
      </div>
    </div>
    {error && <p id="cash-amount-error" className="allocation-warning" role="alert">{error}</p>}
  </>;
}

function CompactPaymentSummary({ plan, combined = false }) {
  if (!plan) return null;
  return (
    <dl className="compact-payment-summary">
      {(plan.discountCents > 0 || plan.surchargeCents > 0) && <div><dt>Subtotal</dt><dd>{centsLabel(plan.subtotalCents)}</dd></div>}
      {combined ? plan.payments.filter(({ adjustmentCents }) => adjustmentCents !== 0).map((payment) => (
        <div key={payment.method}>
          <dt>{payment.label}
            <small className={payment.adjustmentCents < 0 ? "discount-row" : "surcharge-row"}>
              {payment.adjustmentCents < 0 ? "Descuento −" : "Recargo +"} {centsLabel(Math.abs(payment.adjustmentCents))}
            </small>
          </dt>
          <dd>{centsLabel(payment.payableAmountCents)}</dd>
        </div>
      )) : <>
        {plan.discountCents > 0 && <div className="discount-row"><dt>Descuento</dt><dd>− {centsLabel(plan.discountCents)}</dd></div>}
        {plan.surchargeCents > 0 && <div className="surcharge-row"><dt>Recargo</dt><dd>+ {centsLabel(plan.surchargeCents)}</dd></div>}
      </>}
      <div className="compact-payment-total"><dt>Total a cobrar</dt><dd>{centsLabel(plan.totalCents)}</dd></div>
    </dl>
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
