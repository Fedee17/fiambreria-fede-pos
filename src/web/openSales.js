import { defaultOwnerSlot, ownerName } from "../data/cashierOwners.js";

const time = new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });

export function createDraft(id = crypto.randomUUID(), number = 1, ownerSlot = defaultOwnerSlot) {
  return { id, number, ownerSlot, openedAt: Date.now(), rows: [], reference: "" };
}

export function restoreSaleNumbers(state) {
  const drafts = [...state.parked].reverse().concat(state.active);
  const validNumber = (value) => Number.isSafeInteger(value) && value > 0;
  let nextNumber = Math.max(1, validNumber(state.nextNumber) ? state.nextNumber : 1,
    ...drafts.map(({ number }) => validNumber(number) ? number + 1 : 1));
  const numbered = drafts.map((draft) => ({
    ...draft,
    number: validNumber(draft.number) ? draft.number : nextNumber++,
    ownerSlot: ownerName(draft.ownerSlot) ? draft.ownerSlot : defaultOwnerSlot,
  }));
  return { active: numbered.pop(), parked: numbered.reverse(), nextNumber };
}

export const saleNumber = (draft) => `#${String(draft.number).padStart(4, "0")}`;
export const saleTime = (draft) => Number.isFinite(draft.openedAt) ? time.format(draft.openedAt) : null;

export function startNextSale(state, next) {
  return { active: next, parked: [state.active, ...state.parked], nextNumber: state.nextNumber + 1 };
}

export function resumeSale(state, id) {
  const active = state.parked.find((draft) => draft.id === id);
  if (!active) return state;
  const parked = state.parked.filter((draft) => draft.id !== id);
  return { ...state, active, parked: [state.active, ...parked] };
}

export function switchSaleOwner(state, ownerSlot, makeDraft = createDraft) {
  const latest = [state.active, ...state.parked].reduce((sale, draft) =>
    draft.ownerSlot === ownerSlot && (!sale || draft.number > sale.number) ? draft : sale, null);
  if (latest?.id === state.active.id) return state;
  if (latest) return resumeSale(state, latest.id);
  return startNextSale(state, makeDraft(undefined, state.nextNumber, ownerSlot));
}

export function finishSale(state, id, next) {
  if (state.active.id === id) return { ...state, active: next, nextNumber: state.nextNumber + 1 };
  return { ...state, parked: state.parked.filter((draft) => draft.id !== id) };
}
