import { useState } from "react";
import { formatMoney } from "./checkoutModel.js";

export function TicketInputForm({ product, amountCents, disabled, onConfirm, onCancel,
  label = "Peso impreso (kg)", title = "Etiqueta de balanza", cancelLabel = "Cancelar etiqueta" }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");

  function submit(event) {
    event.preventDefault();
    if (disabled) return;
    try {
      onConfirm(value);
    } catch (failure) {
      setError(failure.message);
    }
  }

  return (
    <form className="web-card cashier-scale-label" aria-label={title} onSubmit={submit} onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    }}>
      <p><strong>{product.name}</strong>{amountCents != null && <> · Etiqueta {formatMoney(amountCents)}</>}</p>
      <div className="cashier-scale-fields">
        <label>{label}
          <input autoFocus inputMode="decimal" value={value} disabled={disabled}
            aria-invalid={!!error} aria-describedby={error ? "cashier-scale-error" : undefined}
            onChange={(event) => { setValue(event.target.value); setError(""); }} />
        </label>
        <button className="web-primary" type="submit" disabled={disabled}>Agregar al ticket</button>
        <button className="web-quiet" type="button" onClick={onCancel}>{cancelLabel}</button>
      </div>
      {error && <p className="web-error" id="cashier-scale-error" role="alert">{error}</p>}
    </form>
  );
}
