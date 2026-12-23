import { useRef, useState } from "react";

function loadPending(key, storage) {
  try {
    const stored = storage().getItem(key);
    if (stored === null) return { request: null, storageError: false };
    const request = JSON.parse(stored);
    if (typeof request?.p_request_id !== "string") throw new Error();
    return { request, storageError: false };
  } catch {
    return { request: null, storageError: true };
  }
}

// A Postgres error (SQLSTATE) or a PostgREST error means the server answered and the
// transaction did not commit, so the request can be safely forgotten. A network failure
// or a missing code stays uncertain and keeps the pending request for a retry.
export const serverRejected = (failure) =>
  typeof failure?.code === "string" && /^([0-9A-Z]{5}|PGRST\d{3})$/.test(failure.code);

export const rejectedMessage =
  "La operación no se registró. Revisá los datos y volvé a intentar. Si se repite, avisá al encargado.";

export function usePendingOperation({
  key, send, messages, uncertainMessage, onSuccess, onRejected,
  storage = () => sessionStorage, signal, beforeClear, setAside, isRejection = serverRejected,
}) {
  const [pending, setPending] = useState(() => loadPending(key, storage));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  function clearPending() {
    storage().removeItem(key);
    setPending({ request: null, storageError: false });
  }

  async function submit(request) {
    if (inFlight.current || pending.storageError || signal?.aborted) return;
    try {
      storage().setItem(key, JSON.stringify(request));
    } catch {
      setPending({ ...pending, storageError: true });
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      setPending({ request, storageError: false });
      const { data, error: failure } = await send(request);
      if (signal?.aborted) return;
      if (failure) {
        const known = Object.hasOwn(messages, failure.code);
        if (known || isRejection(failure, request)) {
          clearPending();
          setError(known ? messages[failure.code] : rejectedMessage);
          onRejected?.(failure.code, request);
          return;
        }
        throw failure;
      }
      if (!data?.id) throw new Error();
      beforeClear?.(request);
      clearPending();
      onSuccess(data, request);
    } catch (failure) {
      if (signal?.aborted) return;
      // Someone else may take charge of the uncertain request and keep retrying it.
      if (setAside?.(request, failure)) clearPending();
      else setError(uncertainMessage);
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
