export const saleReferenceLimit = 32;

const time = new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit" });

export function createDraft(id = crypto.randomUUID(), number = 1) {
  return { id, number, openedAt: Date.now(), rows: [], reference: "" };
}

export function restoreSaleNumbers(state) {
  const drafts = [...state.parked].reverse().concat(state.active);
  const validNumber = (value) => Number.isSafeInteger(value) && value > 0;
  let nextNumber = Math.max(1, validNumber(state.nextNumber) ? state.nextNumber : 1,
    ...drafts.map(({ number }) => validNumber(number) ? number + 1 : 1));
  const numbered = drafts.map((draft) => validNumber(draft.number) ? draft : { ...draft, number: nextNumber++ });
  return { active: numbered.pop(), parked: numbered.reverse(), nextNumber };
}

export const saleNumber = (draft) => `#${String(draft.number).padStart(4, "0")}`;
export const saleTime = (draft) => Number.isFinite(draft.openedAt) ? time.format(draft.openedAt) : null;

export function hasSaleContent(draft) {
  return draft.rows.length > 0 || draft.reference.trim() !== "";
}

export function startNextSale(state, next) {
  if (!hasSaleContent(state.active)) return state;
  return { active: next, parked: [state.active, ...state.parked], nextNumber: state.nextNumber + 1 };
}

export function resumeSale(state, id) {
  const active = state.parked.find((draft) => draft.id === id);
  if (!active) return state;
  const parked = state.parked.filter((draft) => draft.id !== id);
  return { ...state, active, parked: hasSaleContent(state.active) ? [state.active, ...parked] : parked };
}

export function finishSale(state, id, next) {
  if (state.active.id === id) return { ...state, active: next, nextNumber: state.nextNumber + 1 };
  return { ...state, parked: state.parked.filter((draft) => draft.id !== id) };
}
