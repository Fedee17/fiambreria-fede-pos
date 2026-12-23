import { notAnswered } from "./offlineSales.js";
import { confirmRealSale, confirmTestSale } from "./supabase.js";
import { usePendingOperation } from "./usePendingOperation.js";

const messages = {
  P1001: "Cambió un precio o una promoción. Revisá el ticket actualizado antes de volver a cobrar.",
  P1002: "Cambió la existencia. Actualizá el catálogo y cobrá de nuevo.",
  "23505": "La venta ya tiene otro cobro asociado. Revisá el ticket guardado.",
  "22023": "El servidor rechazó el ticket. Revisá las cantidades y los importes.",
  P1101: "El ticket cambió antes de la simulación. Revisá los productos y el pago.",
  FISCAL_REJECTED: "La factura de prueba fue rechazada. La venta sigue abierta.",
};

export function useCheckout(client, { key, signal, offline, beforeClear, setAside, onSuccess, onRejected, simulateFiscalSale }) {
  return usePendingOperation({
    key,
    signal,
    storage: () => localStorage,
    beforeClear,
    setAside,
    async send({ printTicket, fiscalType, realSale, soldAt, sale, ...request }) {
      if (realSale) {
        // Known to be offline, or behind other sales: the customer does not wait for an answer.
        if (offline) throw new Error();
        return confirmRealSale(client, request);
      }
      if (fiscalType == null) return confirmTestSale(client, request);
      if (!simulateFiscalSale) throw new Error();
      const result = await simulateFiscalSale(fiscalType, request, signal);
      if (result.status === "authorized") return { data: { ...result.sale, invoice: result.document } };
      return { error: { code: result.status === "rejected" ? "FISCAL_REJECTED" : result.code } };
    },
    messages,
    uncertainMessage: "No se pudo verificar el cobro. Reintentá la misma confirmación.",
    onSuccess,
    onRejected,
    // A fiscal sale may already be authorized when a later step fails: never forget it here.
    isRejection: (failure, request) => request.fiscalType == null && !notAnswered(failure),
  });
}
