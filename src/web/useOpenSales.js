import { useRef, useState } from "react";
import { createDraft, restoreSaleNumbers } from "./openSales.js";

function loadSales(key) {
  const empty = () => ({ active: createDraft(), parked: [], nextNumber: 2 });
  try {
    const saved = sessionStorage.getItem(key);
    if (!saved) return { state: empty(), error: false };
    const state = JSON.parse(saved);
    const validDraft = (draft) => typeof draft?.id === "string" && typeof draft.reference === "string" && Array.isArray(draft.rows);
    if (!validDraft(state.active) || !Array.isArray(state.parked) || !state.parked.every(validDraft)) throw new Error();
    return { state: restoreSaleNumbers(state), error: false };
  } catch {
    return { state: empty(), error: true };
  }
}

export function useOpenSales(key) {
  const [sales, setSales] = useState(() => loadSales(key));
  const current = useRef(sales.state);

  function change(update) {
    const state = update(current.current);
    if (state === current.current) return false;
    try {
      sessionStorage.setItem(key, JSON.stringify(state));
    } catch {
      setSales({ state: current.current, error: true });
      return false;
    }
    current.current = state;
    setSales({ state, error: false });
    return true;
  }

  return { ...sales.state, error: sales.error, change };
}
