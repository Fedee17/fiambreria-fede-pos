import { useEffect, useRef, useState } from "react";
import { ownerName } from "../data/cashierOwners.js";
import { PAYMENT_METHOD_LABELS } from "../data/paymentLogic.js";
import { closingPlan, methodDifferences, moneyInput, moneyOut, movementLabels, movementOrder, movementTotals } from "./cashClosingModel.js";
import { businessDateTime, formatMoney } from "./checkoutModel.js";
import { focusNextFieldOnEnter } from "./formNavigation.js";
import { parseMoneyCents } from "./numberInput.js";
import { addCashMovement, closeCash, getCashStatus, openCash, voidCashMovement } from "./supabase.js";
import { serverRejected } from "./usePendingOperation.js";
import "./cashDialogs.css";

const messages = {
  42501: "Tu cuenta no tiene acceso a Caja.",
  22023: "Revisá los importes.",
  23505: "Ya hay un turno abierto. Volvé a abrir el cierre.",
  P1601: "Ya hay un turno abierto.",
  P1602: "Ese movimiento no está habilitado.",
  P1603: "No se encontró el movimiento.",
  P1604: "Ese movimiento ya quedó en un cierre.",
  P1605: "Hubo ventas o movimientos nuevos. Revisá el conteo y volvé a cerrar.",
};
const failureText = (failure, fallback) => serverRejected(failure) ? messages[failure.code] ?? fallback : null;

const emptyCount = { counted: "", bills: {}, coins: "", left: null, methods: {} };
const signed = (cents) => `${cents > 0 ? "+" : cents < 0 ? "−" : ""}${formatMoney(Math.abs(cents))}`;

function Row({ label, cents, out = false, strong = false }) {
  if (!cents && !strong) return null;
  return <div className={strong ? "cash-row cash-row-total" : "cash-row"}>
    <dt>{label}</dt><dd>{strong ? formatMoney(cents) : `${out ? "−" : "+"}${formatMoney(cents)}`}</dd>
  </div>;
}

function Summary({ status, fund }) {
  const { figures } = status;
  const cash = figures.methods.find(({ method }) => method === "cash");
  return <dl>
    <div className="cash-row"><dt>Fondo inicial</dt><dd>{fund ?? formatMoney(figures.opening_cents)}</dd></div>
    <Row label="Ventas en efectivo" cents={cash?.paid_cents} />
    <Row label="Devoluciones en efectivo" cents={cash?.refunded_cents} out />
    {movementOrder.map((kind) => <Row key={kind} label={movementTotals[kind]} cents={figures.movements[kind]} out={moneyOut.has(kind)} />)}
    <Row label="Efectivo esperado" cents={figures.expected_cash_cents} strong />
  </dl>;
}

function MovementForm({ client, ownerSlot, kinds, onSaved }) {
  const [draft, setDraft] = useState({ kind: kinds[0], amount: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const uncertain = useRef(null);
  const kind = kinds.includes(draft.kind) ? draft.kind : kinds[0];

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    let request = uncertain.current;
    if (!request) {
      try {
        const amount = parseMoneyCents(draft.amount);
        if (!amount) throw new Error("Escribí el importe.");
        request = { p_request_id: crypto.randomUUID(), p_owner_slot: ownerSlot, p_kind: kind, p_amount_cents: amount, p_note: draft.note.trim() };
      } catch (failure) {
        setError(failure.message);
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const { data, error: failure } = await addCashMovement(client, request);
      if (failure) throw failure;
      if (!data?.id) throw new Error();
      uncertain.current = null;
      setDraft({ kind, amount: "", note: "" });
      onSaved();
    } catch (failure) {
      const rejected = failureText(failure, "No se pudo anotar el movimiento.");
      uncertain.current = rejected ? null : request;
      setError(rejected ?? "No se pudo confirmar el movimiento. Volvé a intentar.");
    } finally {
      setBusy(false);
    }
  }

  const locked = busy || uncertain.current !== null;
  return <form className="cash-movement" onSubmit={submit} aria-label="Anotar movimiento">
    <label>Movimiento
      <select value={kind} disabled={locked} onChange={(event) => setDraft({ ...draft, kind: event.target.value })}>
        {kinds.map((id) => <option key={id} value={id}>{movementLabels[id]}</option>)}
      </select>
    </label>
    <label>Importe
      <input inputMode="decimal" value={draft.amount} disabled={locked} maxLength={16}
        onChange={(event) => { setError(""); setDraft({ ...draft, amount: event.target.value }); }} />
    </label>
    <label>{kind === "supplier_payment" ? "Proveedor" : "Detalle"}
      <input value={draft.note} disabled={locked} maxLength={120}
        onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
    </label>
    <button className="web-quiet" disabled={busy}>{busy ? "Anotando…" : uncertain.current ? "Reintentar" : "Anotar"}</button>
    {error && <p className="web-error" role="alert">{error}</p>}
  </form>;
}

function OpeningFund({ client, ownerSlot, status, onSaved }) {
  const [amount, setAmount] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(null);
  if (amount === null) {
    return <>
      <button type="button" className="web-remove" onClick={() => setAmount(moneyInput(status.figures.opening_cents))}>Contar fondo</button>
      {formatMoney(status.figures.opening_cents)}
    </>;
  }

  async function submit(event) {
    event.preventDefault();
    let cents;
    try {
      cents = parseMoneyCents(amount, "el fondo") ?? 0;
    } catch (failure) {
      setError(failure.message);
      return;
    }
    if (request.current?.p_opening_cents !== cents) request.current = { p_request_id: crypto.randomUUID(), p_owner_slot: ownerSlot, p_opening_cents: cents };
    setBusy(true);
    setError("");
    try {
      const { error: failure } = await openCash(client, request.current);
      if (failure) throw failure;
      onSaved();
    } catch (failure) {
      setError(failureText(failure, "No se pudo guardar el fondo.") ?? "No se pudo confirmar el fondo. Volvé a intentar.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="cash-opening" onSubmit={submit} aria-label="Fondo inicial">
    <input inputMode="decimal" autoFocus value={amount} disabled={busy} maxLength={16} aria-label="Fondo contado"
      onChange={(event) => { setError(""); setAmount(event.target.value); }} />
    <button className="web-quiet" disabled={busy}>{busy ? "Guardando…" : "Guardar"}</button>
    {error && <p className="web-error" role="alert">{error}</p>}
  </form>;
}

function CountForm({ client, ownerSlot, status, blocked, onClosed, onStale }) {
  const { settings, figures } = status;
  const [count, setCount] = useState(emptyCount);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A closing without an answer may have been registered: it can only be sent again as it was.
  const [uncertain, setUncertain] = useState(null);
  const others = figures.methods.filter(({ method }) => method !== "cash");
  const change = (values) => { setError(""); setCount((current) => ({ ...current, ...values })); };

  let plan = null;
  let problem = "";
  try {
    plan = closingPlan(status, count);
  } catch (failure) {
    problem = failure.message;
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || blocked || (!plan && !uncertain)) return;
    const request = uncertain ?? {
      p_request_id: crypto.randomUUID(), p_owner_slot: ownerSlot, p_expected_cents: figures.expected_cash_cents,
      p_counted_cents: plan.counted_cents, p_bills: plan.bills, p_methods: plan.methods, p_left_cents: plan.left_cents,
    };
    setBusy(true);
    setError("");
    try {
      const { data, error: failure } = await closeCash(client, request);
      if (failure) throw failure;
      if (!data?.id) throw new Error();
      onClosed(data);
    } catch (failure) {
      const rejected = failureText(failure, "No se pudo cerrar la caja.");
      setUncertain(rejected ? null : request);
      setError(rejected ?? "No se pudo confirmar el cierre. Volvé a intentar.");
      if (failure?.code === "P1605") onStale();
    } finally {
      setBusy(false);
    }
  }

  const locked = busy || uncertain !== null;
  return <form className="cash-count" onSubmit={submit} aria-label="Conteo">
    <fieldset disabled={locked}>
      {settings.cash_count === "bills" ? <div className="cash-bills" onKeyDown={focusNextFieldOnEnter}>
        {settings.bill_values.map((value, index) => <label key={value}>${value.toLocaleString("es-AR")}
          <input inputMode="numeric" autoFocus={index === 0} value={count.bills[value] ?? ""} maxLength={6} aria-label={`Billetes de $${value.toLocaleString("es-AR")}`}
            onChange={(event) => change({ bills: { ...count.bills, [value]: event.target.value } })} />
        </label>)}
        <label>Monedas
          <input inputMode="decimal" value={count.coins} maxLength={16} onChange={(event) => change({ coins: event.target.value })} />
        </label>
      </div> : <label className="cash-counted">Efectivo contado
        <input inputMode="decimal" autoFocus value={count.counted} maxLength={16} onChange={(event) => change({ counted: event.target.value })} />
      </label>}
      {settings.check_methods && others.length > 0 && <div className="cash-methods">
        {others.map(({ method, paid_cents, refunded_cents }) => <label key={method}>{PAYMENT_METHOD_LABELS[method]}
          <input inputMode="decimal" maxLength={16}
            value={count.methods[method] ?? moneyInput(paid_cents - refunded_cents)}
            onChange={(event) => change({ methods: { ...count.methods, [method]: event.target.value } })} />
        </label>)}
      </div>}
      <label>Queda en caja
        <input inputMode="decimal" maxLength={16}
          value={count.left ?? (plan ? moneyInput(plan.left_cents) : "")}
          onChange={(event) => change({ left: event.target.value })} />
      </label>
    </fieldset>
    {(problem || error) && <p className="web-error" role="alert">{error || problem}</p>}
    {blocked && <p className="web-warning" role="status">Esperá a que se registren las ventas sin conexión.</p>}
    <dl>
      {settings.cash_count === "bills" && <div className="cash-row"><dt>Contado</dt><dd>{plan ? formatMoney(plan.counted_cents) : "—"}</dd></div>}
      <div className="cash-row"><dt>Se retira</dt><dd>{plan ? formatMoney(plan.taken_cents) : "—"}</dd></div>
      {plan && methodDifferences(figures, plan.methods).map(({ method, cents }) =>
        <div key={method} className="cash-row cash-off"><dt>Diferencia en {PAYMENT_METHOD_LABELS[method]}</dt><dd>{signed(cents)}</dd></div>)}
      <div className={plan?.difference_cents ? "cash-row cash-row-total cash-off" : "cash-row cash-row-total"}>
        <dt>Diferencia</dt><dd>{!plan ? "—" : plan.difference_cents ? signed(plan.difference_cents) : "Sin diferencia"}</dd>
      </div>
    </dl>
    <button className="web-primary" disabled={busy || blocked || (!plan && !uncertain)}>
      {busy ? "Cerrando…" : uncertain ? "Reintentar" : "Cerrar caja"}
    </button>
  </form>;
}

function Closings({ closings }) {
  if (!closings.length) return null;
  return <details className="cash-more">
    <summary>Cierres anteriores</summary>
    <ul className="web-history">
      {closings.map((closing) => <li key={closing.id}>
        <strong>{businessDateTime.format(new Date(closing.closed_at))} · {formatMoney(closing.counted_cents)}</strong>
        <small>{closing.difference_cents ? `Diferencia ${signed(closing.difference_cents)}` : "Sin diferencia"}
          {methodDifferences(closing.figures, closing.methods).map(({ method, cents }) => ` · ${PAYMENT_METHOD_LABELS[method]} ${signed(cents)}`).join("")}
          {" · "}{closing.figures.sales} {closing.figures.sales === 1 ? "venta" : "ventas"} · {formatMoney(closing.figures.sales_cents)}
          {" · "}quedó {formatMoney(closing.left_cents)}{closing.closed_owner_slot && <> · {ownerName(closing.closed_owner_slot)}</>}</small>
      </li>)}
    </ul>
  </details>;
}

export function CashClosing({ client, ownerSlot, blocked, onClose }) {
  const dialog = useRef(null);
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState(null);
  const [closed, setClosed] = useState(null);
  const status = loaded?.status;

  useEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    getCashStatus(client, ownerSlot, controller.signal).then(
      (result) => { if (!controller.signal.aborted) setLoaded({ status: result }); },
      (failure) => { if (!controller.signal.aborted) setLoaded((current) => ({ ...current, error: failureText(failure, "") || "No se pudo consultar la caja. Revisá la conexión." })); },
    );
    return () => controller.abort();
  }, [client, ownerSlot, reload]);

  const refresh = () => setReload((count) => count + 1);
  const daily = status?.settings.mode === "daily";
  const others = status?.figures.methods.filter(({ method }) => method !== "cash") ?? [];
  const quiet = status && !status.figures.sales && !status.figures.methods.length && !Object.keys(status.figures.movements).length;

  return (
    <dialog className="web-card cash-dialog" ref={dialog} onClose={onClose} aria-labelledby="cash-title">
      <header>
        <h2 id="cash-title">{daily ? "Cierre del día" : "Cierre de caja"}{status?.drawer && ` · ${ownerName(status.drawer)}`}</h2>
        <button className="cash-dialog-close" type="button" onClick={() => dialog.current.close()}>Cerrar</button>
      </header>
      {!status ? <p className={loaded?.error ? "web-error" : undefined} role={loaded?.error ? "alert" : "status"}>
        {loaded?.error ?? "Consultando la caja…"}</p> : <>
        {loaded.error && <p className="web-error" role="alert">{loaded.error}</p>}
        {closed && <p className="web-success" role="status">
          Caja cerrada{closed.difference_cents ? ` · diferencia ${signed(closed.difference_cents)}` : " sin diferencia"} · quedan {formatMoney(closed.left_cents)}.
        </p>}
        <div className="cash-ledger">
          <p className="web-muted">Desde {businessDateTime.format(new Date(status.period.opened_at ?? status.period.started_at))}
            {" · "}{status.figures.sales} {status.figures.sales === 1 ? "venta" : "ventas"} · {formatMoney(status.figures.sales_cents)}</p>
          <Summary status={status} fund={!daily && !status.period.session_id && quiet ? <OpeningFund key={reload} client={client} ownerSlot={ownerSlot} status={status} onSaved={refresh} />
            : null} />
          {others.length > 0 && <dl className="cash-other-methods">
            {others.map(({ method, paid_cents, refunded_cents }) => <div key={method} className="cash-row">
              <dt>{PAYMENT_METHOD_LABELS[method]}</dt><dd>{formatMoney(paid_cents - refunded_cents)}</dd></div>)}
          </dl>}
          {status.settings.movements.length > 0 && <details className="cash-more"
            onToggle={(event) => { if (event.currentTarget.open) event.currentTarget.querySelector("input").focus(); }}>
            <summary>Anotar movimiento</summary>
            <MovementForm client={client} ownerSlot={ownerSlot}
              kinds={movementOrder.filter((kind) => status.settings.movements.includes(kind))} onSaved={refresh} />
          </details>}
          {status.movements.length > 0 && <ul className="cash-movements">
            {status.movements.map((movement) => <li key={movement.id} className={movement.voided ? "cash-voided" : undefined}>
              <span>{movementLabels[movement.kind]}{movement.note && ` · ${movement.note}`}
                <small>{businessDateTime.format(new Date(movement.created_at))} · {ownerName(movement.owner_slot)}{movement.voided && <> · <b>Anulado</b></>}</small></span>
              <strong>{moneyOut.has(movement.kind) ? "−" : "+"}{formatMoney(movement.amount_cents)}</strong>
              {!movement.voided && <button type="button" className="web-remove" onClick={async () => {
                const { error } = await voidCashMovement(client, movement.id, ownerSlot).then((result) => result, (failure) => ({ error: failure }));
                if (error) setLoaded((current) => ({ ...current, error: failureText(error, "No se pudo anular el movimiento.") ?? "No se pudo anular el movimiento. Revisá la conexión." }));
                refresh();
              }}>Anular</button>}
            </li>)}
          </ul>}
        </div>
        <CountForm key={status.closings.length} client={client} ownerSlot={ownerSlot} status={status}
          blocked={blocked} onStale={refresh} onClosed={(closing) => { setClosed(closing); refresh(); }} />
        <Closings closings={status.closings} />
      </>}
    </dialog>
  );
}
