import { useEffect, useState } from "react";
import { Cashier } from "./Cashier.jsx";
import { cashierKeys, restoreCashierStorage } from "./cashierStorage.js";

export function CashierTab({ client, userId, visible, homeVisible, canManage, onOpenCashier, onOpenStock, simulateFiscalSale }) {
  const [status, setStatus] = useState({ message: "Abriendo Caja…" });
  // "Usar Caja acá" takes the lock from the other tab; that tab stops and offers the same button.
  const [steal, setSteal] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const hold = new AbortController();
    const keys = cashierKeys(client.supabaseUrl, userId);
    let release;
    // Only say Caja is elsewhere when the lock is not granted right away.
    const busy = setTimeout(() => setStatus({ taken: true }), 500);
    async function open() {
      try {
        const waiting = new Promise((resolve) => { release = resolve; });
        await navigator.locks.request(keys.sales, steal ? { steal: true } : { signal: controller.signal }, async () => {
          clearTimeout(busy);
          if (controller.signal.aborted) return;
          restoreCashierStorage(keys, sessionStorage, localStorage);
          setStatus({ keys, signal: hold.signal });
          await waiting;
        });
      } catch (error) {
        clearTimeout(busy);
        if (controller.signal.aborted) return;
        hold.abort();
        // AbortError here means another tab took Caja with "Usar Caja acá".
        setStatus(error?.name === "AbortError" ? { taken: true }
          : { error: "No se pudo recuperar Caja. Revisá que el navegador permita guardar datos y volvé a abrir la página." });
      }
    }
    void open();
    return () => {
      clearTimeout(busy);
      controller.abort();
      hold.abort();
      release?.();
    };
  }, [client, userId, steal]);

  if (status.keys && !status.signal.aborted) {
    return <Cashier client={client} visible={visible} keys={status.keys} signal={status.signal}
      homeVisible={homeVisible} canManage={canManage} onOpenCashier={onOpenCashier} onOpenStock={onOpenStock}
      simulateFiscalSale={simulateFiscalSale} />;
  }
  return <div className={visible ? "web-cashier-view" : undefined} hidden={!visible && !homeVisible}>
    {status.taken ? <div className="web-notice web-notice-taken" role="status">
      <p>Caja está abierta en otra pestaña.</p>
      <button type="button" className="web-primary" onClick={() => {
        setStatus({ message: "Abriendo Caja…" });
        setSteal((count) => count + 1);
      }}>Usar Caja acá</button>
    </div> : <p className={status.error ? "web-notice web-error" : "web-notice"} role={status.error ? "alert" : "status"}>{status.error ?? status.message}</p>}
  </div>;
}
