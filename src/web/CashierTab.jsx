import { useEffect, useState } from "react";
import { Cashier } from "./Cashier.jsx";
import { cashierKeys, restoreCashierStorage } from "./cashierStorage.js";

export function CashierTab({ client, userId, visible, homeVisible, canManage, onOpenCashier, onOpenStock, simulateFiscalSale }) {
  const [status, setStatus] = useState({ message: "Abriendo Caja…" });

  useEffect(() => {
    const controller = new AbortController();
    const keys = cashierKeys(client.supabaseUrl, userId);
    let release;
    async function open() {
      try {
        const waiting = new Promise((resolve) => { release = resolve; });
        const locked = navigator.locks.request(keys.sales, { signal: controller.signal }, async () => {
          if (controller.signal.aborted) return;
          restoreCashierStorage(keys, sessionStorage, localStorage);
          setStatus({ keys, signal: controller.signal });
          await waiting;
        });
        setStatus({ message: "Si Caja está abierta en otra pestaña, cerrala para continuar acá." });
        await locked;
      } catch {
        if (!controller.signal.aborted) {
          setStatus({ error: "No se pudo recuperar Caja. Revisá que el navegador permita guardar datos y volvé a abrir la página." });
        }
      }
    }
    void open();
    return () => {
      controller.abort();
      release?.();
    };
  }, [client, userId]);

  if (status.keys && !status.signal.aborted) {
    return <Cashier client={client} visible={visible} keys={status.keys} signal={status.signal}
      homeVisible={homeVisible} canManage={canManage} onOpenCashier={onOpenCashier} onOpenStock={onOpenStock}
      simulateFiscalSale={simulateFiscalSale} />;
  }
  return <div className={visible ? "web-cashier-view" : undefined} hidden={!visible && !homeVisible}>
    <p className="web-card" role={status.error ? "alert" : "status"}>{status.error ?? status.message}</p>
  </div>;
}
