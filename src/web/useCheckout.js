import { useRef, useState } from "react";
import { confirmTestSale } from "./supabase.js";

const rejected = new Set(["P1001", "P1002", "22023"]);
const serverMessages = {
  P1001: "Cambió un precio. Revisá el ticket actualizado antes de volver a cobrar.",
  P1002: "Cambió la existencia. Revisá el stock y confirmalo de nuevo.",
  "22023": "El servidor rechazó el ticket. Revisá las cantidades y los importes.",
};

function loadPending(key) {
  try {
    const stored = sessionStorage.getItem(key);
    if (stored === null) return { request: null, storageError: false };
    const request = JSON.parse(stored);
    if (!request?.p_request_id || !Array.isArray(request.p_items)) throw new Error();
    return { request, storageError: false };
  } catch {
    return { request: null, storageError: true };
  }
}

export function useCheckout(client, userId, onSuccess, onRejected) {
  const key = `pos-test-checkout:${client.supabaseUrl}:${userId}`;
  const [pending, setPending] = useState(() => loadPending(key));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  function clearPending() {
    sessionStorage.removeItem(key);
    setPending({ request: null, storageError: false });
  }

  async function submit(request) {
    if (inFlight.current || pending.storageError) return;
    try {
      sessionStorage.setItem(key, JSON.stringify(request));
    } catch {
      setPending({ ...pending, storageError: true });
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      setPending({ request, storageError: false });
      const { data, error: failure } = await confirmTestSale(client, request);
      if (failure) {
        if (rejected.has(failure.code)) {
          clearPending();
          setError(serverMessages[failure.code]);
          onRejected();
          return;
        }
        throw failure;
      }
      if (!data?.id) throw new Error();
      clearPending();
      onSuccess(data);
    } catch {
      setError("No se pudo verificar el cobro. Reintentá la misma confirmación.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return {
    submit, busy, error,
    pending: pending.request,
    storageError: pending.storageError,
    clearError: () => setError(""),
  };
}
