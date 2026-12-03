import { useState } from "react";
import { formatMoney } from "./checkoutModel.js";

export function ScaleLabelForm({ product, amountCents, disabled, onConfirm, onCancel }) {
  const [weight, setWeight] = useState("");
  const [error, setError] = useState("");

  function submit(event) {
    event.preventDefault();
    try {
      onConfirm(weight);
    } catch (failure) {
      setError(failure.message);
    }
  }

  return (
    <form className="web-card cashier-scale-label" aria-label="Etiqueta de balanza" onSubmit={submit}>
      <p><strong>{product.name}</strong> · Etiqueta {formatMoney(amountCents)}</p>
      <label>Peso impreso (kg)
        <input autoFocus inputMode="decimal" value={weight} disabled={disabled}
          aria-invalid={!!error} aria-describedby={error ? "cashier-scale-error" : undefined}
          onChange={(event) => { setWeight(event.target.value); setError(""); }} />
      </label>
      {error && <p className="web-error" id="cashier-scale-error" role="alert">{error}</p>}
      <div className="cashier-scale-actions">
        <button className="web-primary" type="submit" disabled={disabled}>Agregar al ticket</button>
        <button className="web-quiet" type="button" onClick={onCancel}>Cancelar etiqueta</button>
      </div>
    </form>
  );
}
