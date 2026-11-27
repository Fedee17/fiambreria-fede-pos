import { PAYMENT_METHODS } from "../data/paymentLogic.js";
import { formatMoney } from "./checkoutModel.js";

function Method({ label, value, onChange }) {
  return (
    <label>{label}
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {PAYMENT_METHODS.map(({ key, label: method }) => <option key={key} value={key}>{method}</option>)}
      </select>
    </label>
  );
}

export function Payment({ payment, update, plan, error }) {
  return (
    <fieldset className="web-payment">
      <legend>Pago</legend>
      <label className="web-check">
        <input type="checkbox" checked={payment.combined} onChange={(event) => update("combined", event.target.checked)} />
        Pago combinado
      </label>
      <div className="web-fields">
        <Method label={payment.combined ? "Primer medio" : "Medio de pago"} value={payment.first}
          onChange={(value) => update("first", value)} />
        {payment.combined && <>
          <Method label="Segundo medio" value={payment.second} onChange={(value) => update("second", value)} />
          <label>Primer importe base
            <input inputMode="decimal" value={payment.firstAmount}
              onChange={(event) => update("firstAmount", event.target.value)} placeholder="0,00" />
          </label>
          <div className="web-amount-preview">
            <span>Segundo importe base</span>
            <output>{plan ? formatMoney(plan.payments[1].baseAmountCents) : "—"}</output>
          </div>
        </>}
        {!payment.combined && payment.first === "cash" && <label>Dinero recibido (opcional)
          <input inputMode="decimal" value={payment.cashReceived}
            onChange={(event) => update("cashReceived", event.target.value)} placeholder="Importe exacto" />
        </label>}
      </div>
      {error && <p className="web-error" role="status">{error}</p>}
      {plan && <dl className="web-summary">
        {payment.combined && plan.payments.map((part) => <div key={part.method}>
          <dt>{part.label}</dt><dd>{formatMoney(part.payableAmountCents)}</dd>
        </div>)}
        {plan.discountCents > 0 && <div><dt>Descuento</dt><dd>−{formatMoney(plan.discountCents)}</dd></div>}
        {plan.surchargeCents > 0 && <div><dt>Recargo</dt><dd>+{formatMoney(plan.surchargeCents)}</dd></div>}
        {!payment.combined && payment.first === "cash" &&
          <div><dt>Vuelto</dt><dd>{formatMoney(plan.payments[0].changeCents)}</dd></div>}
      </dl>}
    </fieldset>
  );
}
