// Enter moves to the next field instead of submitting the form, so a barcode reader (which
// ends every scan with Enter) or an operator typing fast never saves a sheet by accident.
// The form is still saved with its submit button.

const typingFields = new Set(["INPUT", "SELECT"]);

// Fields Enter can land on: visible, enabled inputs and selects, plus the submit button.
export function isEnterStop(element) {
  if (element.disabled || element.tabIndex < 0 || element.type === "hidden") return false;
  if (element.tagName === "BUTTON") return element.type === "submit";
  return typingFields.has(element.tagName) || element.tagName === "TEXTAREA";
}

export function nextEnterStop(elements, current) {
  const stops = elements.filter((element) => element === current || isEnterStop(element));
  return stops[stops.indexOf(current) + 1] ?? null;
}

export function focusNextFieldOnEnter(event) {
  const { target } = event;
  if (event.defaultPrevented || event.key !== "Enter" || event.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
  if (!typingFields.has(target.tagName) || !target.form) return;
  event.preventDefault();
  // The field's own form: a field can belong to a form placed elsewhere (form attribute).
  const next = nextEnterStop([...target.form.elements].filter((element) => element.getClientRects().length > 0), target);
  next?.focus();
  if (next?.tagName === "INPUT" && typeof next.select === "function" && next.type !== "checkbox") next.select();
}
