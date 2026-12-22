import { useEffect, useState } from "react";
import { movementOrder, movementTotals } from "./cashClosingModel.js";
import { getCashStatus, saveCashSettings } from "./supabase.js";
import { serverRejected } from "./usePendingOperation.js";
import "./settings.css";

const messages = {
  42501: "Hace falta permiso de gestión para cambiar la configuración.",
  22023: "Revisá la configuración.",
  P1606: "La configuración cambió. Volvé a abrirla.",
  P1607: "Cerrá la caja antes de cambiar si es compartida o una por dueño.",
};

const choices = [
  ["mode", "Cuándo se cierra", [["shift", "Por turnos"], ["daily", "Uno por día"]]],
  ["scope", "Caja", [["shared", "Compartida"], ["owner", "Una por dueño"]]],
  ["cash_count", "Conteo del efectivo", [["total", "Total"], ["bills", "Por billete"]]],
];
const formOf = ({ mode, scope, movements, cash_count, check_methods }) =>
  ({ mode, scope, movements: movementOrder.filter((kind) => movements.includes(kind)), cash_count, check_methods });

export function CashSettings({ client, visible }) {
  const [loaded, setLoaded] = useState(null);
  const [draft, setDraft] = useState(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    getCashStatus(client, 1, controller.signal).then(({ settings }) => {
      if (controller.signal.aborted) return;
      setLoaded(settings);
      setDraft(formOf(settings));
    }, () => { if (!controller.signal.aborted) setError("No se pudo cargar la configuración. Revisá la conexión."); });
    return () => controller.abort();
  }, [client, visible, reload]);

  const change = (values) => { setNotice(""); setError(""); setDraft((current) => ({ ...current, ...values })); };
  const changed = draft && loaded && JSON.stringify(draft) !== JSON.stringify(formOf(loaded));

  async function submit(event) {
    event.preventDefault();
    if (busy || !changed) return;
    setBusy(true);
    try {
      const { data, error: failure } = await saveCashSettings(client, loaded.revision, draft);
      if (failure) throw failure;
      setLoaded(data);
      setDraft(formOf(data));
      setNotice("Configuración guardada.");
    } catch (failure) {
      setError(serverRejected(failure) ? messages[failure.code] ?? "No se pudo guardar la configuración."
        : "No se pudo confirmar el cambio. Volvé a abrir la configuración.");
      if (failure?.code === "P1606") setReload((count) => count + 1);
    } finally {
      setBusy(false);
    }
  }

  if (!visible) return null;
  return <>
    <div className="web-page-heading"><h1>Configuración</h1></div>
    <section className="settings-card" aria-labelledby="cash-settings-title">
      <h2 id="cash-settings-title">Cierre de caja</h2>
      {!draft ? <p className={error ? "web-error" : undefined} role={error ? "alert" : "status"}>{error || "Cargando…"}</p>
        : <form onSubmit={submit}>
          <fieldset className="settings-fields" disabled={busy}>
            {choices.map(([key, label, options]) => <div key={key} role="radiogroup" aria-labelledby={`settings-${key}`} className="settings-row">
              <span id={`settings-${key}`}>{label}</span>
              <div className="settings-options">
                {options.map(([value, text]) => <label key={value} className="settings-option">
                  <input type="radio" name={key} checked={draft[key] === value} onChange={() => change({ [key]: value })} />
                  {text}
                </label>)}
              </div>
            </div>)}
            <div role="group" aria-labelledby="settings-movements" className="settings-row">
              <span id="settings-movements">Movimientos</span>
              <div className="settings-options">
                {movementOrder.map((kind) => <label key={kind} className="settings-option">
                  <input type="checkbox" checked={draft.movements.includes(kind)}
                    onChange={(event) => change({ movements: movementOrder.filter((id) =>
                      id === kind ? event.target.checked : draft.movements.includes(id)) })} />
                  {movementTotals[kind]}
                </label>)}
              </div>
            </div>
            <div className="settings-row">
              <span>Otros medios</span>
              <label className="settings-option">
                <input type="checkbox" checked={draft.check_methods} onChange={(event) => change({ check_methods: event.target.checked })} />
                Controlar también transferencias, tarjetas y QR
              </label>
            </div>
          </fieldset>
          {error && <p className="web-error" role="alert">{error}</p>}
          {notice && <p className="settings-saved" role="status">{notice}</p>}
          {(changed || busy) && <button className="web-primary" disabled={busy}>{busy ? "Guardando…" : "Guardar"}</button>}
        </form>}
    </section>
  </>;
}
