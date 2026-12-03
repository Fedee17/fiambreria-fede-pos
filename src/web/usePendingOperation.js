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

export function usePendingOperation({
  key, send, messages, uncertainMessage, onSuccess, onRejected,
  storage = () => sessionStorage, signal, beforeClear,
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
        if (Object.hasOwn(messages, failure.code)) {
          clearPending();
          setError(messages[failure.code]);
          onRejected?.(failure.code);
          return;
        }
        throw failure;
      }
      if (!data?.id) throw new Error();
      beforeClear?.(request);
      clearPending();
      onSuccess(data, request);
    } catch {
      setError(uncertainMessage);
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
