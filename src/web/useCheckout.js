import { confirmTestSale } from "./supabase.js";
import { usePendingOperation } from "./usePendingOperation.js";

const messages = {
  P1001: "Cambió un precio. Revisá el ticket actualizado antes de volver a cobrar.",
  P1002: "Cambió la existencia. Revisá el stock y confirmalo de nuevo.",
  "23505": "La venta ya tiene otro cobro asociado. Revisá el ticket guardado.",
  "22023": "El servidor rechazó el ticket. Revisá las cantidades y los importes.",
};

export function useCheckout(client, { key, signal, beforeClear, onSuccess, onRejected }) {
  return usePendingOperation({
    key,
    signal,
    storage: () => localStorage,
    beforeClear,
    send: ({ printTicket, ...request }) => confirmTestSale(client, request),
    messages,
    uncertainMessage: "No se pudo verificar el cobro. Reintentá la misma confirmación.",
    onSuccess,
    onRejected,
  });
}
