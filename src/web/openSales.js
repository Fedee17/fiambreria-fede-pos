export const saleReferenceLimit = 32;

export function createDraft(id = crypto.randomUUID()) {
  return { id, rows: [], reference: "" };
}

export function hasSaleContent(draft) {
  return draft.rows.length > 0 || draft.reference.trim() !== "";
}

export function startNextSale(state, next) {
  if (!hasSaleContent(state.active)) return state;
  return { active: next, parked: [state.active, ...state.parked] };
}

export function resumeSale(state, id) {
  const active = state.parked.find((draft) => draft.id === id);
  if (!active) return state;
  const parked = state.parked.filter((draft) => draft.id !== id);
  return { active, parked: hasSaleContent(state.active) ? [state.active, ...parked] : parked };
}

export function finishSale(state, id, next) {
  if (state.active.id === id) return { ...state, active: next };
  return { ...state, parked: state.parked.filter((draft) => draft.id !== id) };
}
