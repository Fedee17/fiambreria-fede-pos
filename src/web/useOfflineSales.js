import { useCallback, useEffect, useRef, useState } from "react";
import { enqueueSale, readQueue, registerQueue } from "./offlineSales.js";
import { confirmRealSale } from "./supabase.js";
import { serverRejected } from "./usePendingOperation.js";

const retryMs = 10000;

function load(key) {
  try {
    return { queue: readQueue(localStorage, key), error: false };
  } catch {
    return { queue: [], error: true };
  }
}

// onReconnect runs after a check with no sales left to send, to find out whether there is connection again.
export function useOfflineSales(client, { key, signal, onRegistered, onReconnect }) {
  const [saved, setSaved] = useState(() => load(key));
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const sending = useRef(false);
  const callbacks = useRef({});
  useEffect(() => { callbacks.current = { onRegistered, onReconnect }; });
  const waiting = saved.queue.filter(({ rejected }) => !rejected);

  const register = useCallback(async ({ retryRejected = false } = {}) => {
    if (sending.current || signal.aborted) return;
    sending.current = true;
    let sent = 0;
    try {
      const failure = await registerQueue({
        storage: localStorage, key, signal, retryRejected,
        send: (request) => confirmRealSale(client, request),
        onChange: () => { sent += 1; setSaved(load(key)); },
      });
      if (signal.aborted) return;
      if (failure) setOffline(!serverRejected(failure));
      else if (sent) setOffline(false);
      if (sent) callbacks.current.onRegistered();
    } catch {
      setSaved(load(key));
    } finally {
      sending.current = false;
    }
  }, [client, key, signal]);

  const active = waiting.length > 0;
  useEffect(() => {
    if (!active && !offline) return;
    const attempt = () => active ? void register() : callbacks.current.onReconnect();
    const timer = setInterval(attempt, retryMs);
    if (active) attempt();
    window.addEventListener("online", attempt);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", attempt);
    };
  }, [active, offline, register]);

  useEffect(() => {
    const lost = () => setOffline(true);
    window.addEventListener("offline", lost);
    return () => window.removeEventListener("offline", lost);
  }, []);

  // Throws when the browser cannot save it: the sale must not be closed then.
  function add(entry) {
    enqueueSale(localStorage, key, entry);
    setSaved(load(key));
    void register();
  }

  return {
    ...saved, waiting, offline, setOffline, add,
    rejected: saved.queue.filter(({ rejected }) => rejected),
    retryRejected: () => register({ retryRejected: true }),
  };
}
