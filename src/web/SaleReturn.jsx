import { useEffect, useRef, useState } from "react";
import { PAYMENT_METHOD_LABELS } from "../data/paymentLogic.js";
import { formatMoney, formatQuantity } from "./checkoutModel.js";
import { parseQuantityMilli } from "./numberInput.js";
import { lineKey, pendingMilli, planReturn, returnReasons } from "./returnModel.js";
import { returnRealSale } from "./supabase.js";
import { serverRejected } from "./usePendingOperation.js";

const messages = {
  42501: "Tu cuenta no tiene permiso para anular ventas.",
  P1501: "No se encontró la venta.",
  P1502: "Esta venta tiene factura electrónica: se anula con una nota de crédito.",
  P1503: "La venta cambió. Volvé a buscarla.",
};

const quantityOf = (item, text) => {
  const quantity = parseQuantityMilli(text, `la cantidad de ${item.name}`);
  if (!quantity || (item.unit_type === "unit" && quantity % 1000)) throw new Error(`Revisá la cantidad de ${item.name}.`);
  if (quantity > pendingMilli(item)) throw new Error(`De ${item.name} se puede devolver hasta ${formatQuantity(pendingMilli(item))}.`);
  return quantity;
};

// Starts with the chosen line, or with everything still sold: either way it only needs confirming.
export function SaleReturn({ client, sale, line, ownerSlot, onDone, onCancel }) {
  const items = sale.items.filter((item) => pendingMilli(item) > 0);
  const [selected, setSelected] = useState(() => Object.fromEntries(items.map((item) => [lineKey(item), !line || lineKey(item) === line])));
  const [amounts, setAmounts] = useState(() => Object.fromEntries(items.map((item) => [lineKey(item), formatQuantity(pendingMilli(item))])));
  const [reason, setReason] = useState("charge_error");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A request without an answer may have been registered: it can only be sent again as it was.
  const [uncertain, setUncertain] = useState(null);
  const sending = useRef(false);
  const form = useRef(null);

  useEffect(() => {
    const field = form.current.querySelector('input[inputmode="decimal"]:enabled, select');
    field.focus();
    if (field.tagName === "INPUT") field.select();
  }, []);

  let plan = null;
  let problem = "";
  try {
    const quantities = Object.fromEntries(items.filter((item) => selected[lineKey(item)])
      .map((item) => [lineKey(item), quantityOf(item, amounts[lineKey(item)])]));
    if (Object.keys(quantities).length) plan = planReturn(sale, quantities);
  } catch (failure) {
    problem = failure.message;
  }
  const whole = !sale.returns.length && plan?.items.length === sale.items.length
    && plan.items.every((line, index) => line.quantity_milli === items[index].quantity_milli);
  const locked = busy || uncertain !== null;

  async function submit(event) {
    event.preventDefault();
    if (sending.current || (!plan && !uncertain)) return;
    const request = uncertain ?? {
      p_request_id: crypto.randomUUID(), p_sale_id: sale.id, p_owner_slot: ownerSlot, p_reason: reason,
      p_items: plan.items, p_refund_cents: plan.refund_cents,
    };
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const { data, error: failure } = await returnRealSale(client, request);
      if (failure) throw failure;
      if (!data?.id) throw new Error();
      onDone();
    } catch (failure) {
      const rejected = serverRejected(failure);
      setUncertain(rejected ? null : request);
      setError(rejected ? messages[failure.code] ?? "No se pudo anular. Volvé a buscar la venta."
        : "No se pudo confirmar la respuesta. Volvé a intentar.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <form className="sale-return" ref={form} onSubmit={submit} aria-label="Anular venta">
      <ul>
        {items.map((item) => {
          const key = lineKey(item);
          const countable = item.unit_type === "kg" || (item.unit_type === "unit" && pendingMilli(item) > 1000);
          return <li key={key}>
            <label className="sale-return-item">
              <input type="checkbox" checked={selected[key]} disabled={locked}
                onChange={(event) => setSelected({ ...selected, [key]: event.target.checked })} />
              <span>{item.name}</span>
            </label>
            {countable && selected[key] && <label className="sale-return-quantity">
              <input inputMode="decimal" value={amounts[key]} disabled={locked} aria-label={`Cantidad de ${item.name}`}
                onChange={(event) => setAmounts({ ...amounts, [key]: event.target.value })} />
              <span>{item.unit_type === "kg" ? "kg" : "u."}</span>
            </label>}
          </li>;
        })}
      </ul>
      <label>Motivo
        <select value={reason} disabled={locked} onChange={(event) => setReason(event.target.value)}>
          {Object.entries(returnReasons).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {plan?.payments.length > 1 && <p className="web-muted">
        {plan.payments.map((pay) => `${PAYMENT_METHOD_LABELS[pay.method]} ${formatMoney(pay.amount_cents)}`).join(" · ")}
      </p>}
      {(problem || error) && <p className="web-error" role="alert">{error || problem}</p>}
      <div className="sale-return-actions">
        <button type="button" className="web-quiet" onClick={onCancel} disabled={busy}>Cancelar</button>
        <button type="submit" className="web-primary" disabled={busy || (!plan && !uncertain)}>
          {busy ? "Anulando…" : uncertain ? "Reintentar"
            : `${whole ? "Anular venta" : "Anular productos"}${plan ? ` · devolver ${formatMoney(plan.refund_cents)}` : ""}`}
        </button>
      </div>
    </form>
  );
}
