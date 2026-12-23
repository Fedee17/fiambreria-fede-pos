import assert from "node:assert/strict";
import test from "node:test";
import { focusNextFieldOnEnter, isEnterStop, nextEnterStop } from "../src/web/formNavigation.js";

const field = (tagName, extra = {}) => ({ tagName, type: "text", disabled: false, tabIndex: 0, focused: false,
  focus() { this.focused = true; }, select() {}, getClientRects: () => [1], ...extra });

test("Enter en la ficha pasa al campo siguiente y no guarda", () => {
  const name = field("INPUT");
  const hiddenField = field("INPUT", { getClientRects: () => [] });
  const off = field("INPUT", { disabled: true });
  const cancel = field("BUTTON", { type: "button" });
  const barcode = field("INPUT");
  const save = field("BUTTON", { type: "submit" });
  const form = { elements: [name, hiddenField, off, cancel, barcode, save] };
  for (const element of form.elements) element.form = form;

  let prevented = 0;
  focusNextFieldOnEnter({ key: "Enter", target: name, preventDefault: () => { prevented += 1; } });
  assert.equal(prevented, 1, "un lector de código de barras termina con Enter: no debe enviar la ficha");
  assert.equal(barcode.focused, true);

  assert.equal(nextEnterStop(form.elements, barcode), save);
  assert.equal(nextEnterStop(form.elements, save), null);
  assert.equal(isEnterStop(cancel), false);
});

test("Enter conserva su función en botones y con modificadores", () => {
  const name = field("INPUT");
  name.form = { elements: [name] };
  for (const event of [
    { key: "Enter", target: field("BUTTON", { type: "submit" }) },
    { key: "Enter", target: field("TEXTAREA") },
    { key: "Enter", target: name, shiftKey: true },
    { key: "Tab", target: name },
    { key: "Enter", target: name, defaultPrevented: true },
  ]) {
    let prevented = false;
    focusNextFieldOnEnter({ ...event, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, false, `${event.key} en ${event.target.tagName}`);
  }
});
