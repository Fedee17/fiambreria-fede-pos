import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const componentFiles = ["App.jsx", "PaymentModal.jsx", "FiscalInvoiceModal.jsx", "FiscalHistoryModal.jsx"];

test("every modal dialog has a visible accessible name", async () => {
  for (const file of componentFiles) {
    const source = await readFile(new URL(`../src/${file}`, import.meta.url), "utf8");
    const dialogTags = [...source.matchAll(/<(?:div|form|section)\b[^>]*\brole="dialog"[^>]*>/g)].map((match) => match[0]);
    assert.ok(dialogTags.length > 0, `${file} should contain at least one dialog`);

    for (const tag of dialogTags) {
      const label = tag.match(/aria-labelledby="([^"]+)"/)?.[1];
      assert.ok(label, `${file} contains an unnamed dialog: ${tag}`);
      assert.match(source, new RegExp(`id="${label}"`), `${file} is missing the dialog label ${label}`);
    }
  }
});

test("visible validation errors are announced to assistive technology", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  const errorTags = [...source.matchAll(/<(?:div|p|small)\b[^>]*className="(?:field-error|allocation-warning|system-alert)"[^>]*>/g)].map((match) => match[0]);
  assert.ok(errorTags.length > 0, "App should contain visible validation errors");

  for (const tag of errorTags) {
    assert.match(tag, /role="alert"/, `validation error is not announced: ${tag}`);
  }
});

test("destructive and stock-risk dialogs expose their visible warning", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  const warningDialogs = [...source.matchAll(/<section\b[^>]*className="delete-modal[^"]*"[^>]*role="dialog"[^>]*>/g)].map((match) => match[0]);
  assert.ok(warningDialogs.length > 0, "App should contain warning dialogs");

  for (const tag of warningDialogs) {
    const description = tag.match(/aria-describedby="([^"]+)"/)?.[1];
    assert.ok(description, `warning dialog has no description: ${tag}`);
    assert.match(source, new RegExp(`id="${description}"`), `warning dialog is missing ${description}`);
  }
});

test("product and supplier field errors are associated with their inputs", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  const errorIds = [...source.matchAll(/id="((?:product|supplier)-[^"]+-error)"/g)].map((match) => match[1]);
  assert.equal(errorIds.length, 10);

  for (const id of errorIds) {
    assert.match(source, new RegExp(`aria-describedby=\\{[^}]*"${id}"`), `${id} is not associated with an input`);
  }
  assert.equal((source.match(/aria-invalid=\{/g) ?? []).length, 10);
});

test("operational success messages are announced without overriding controls", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  const statusTags = [...source.matchAll(/<(?:div|p)\b[^>]*className="(?:success-note|system-note)"[^>]*>/g)].map((match) => match[0]);
  assert.equal(statusTags.length, 3);
  for (const tag of statusTags) assert.match(tag, /role="status"/);
  assert.match(source, /<button className="toast" type="button" aria-live="polite"/);
});

test("cash checkout associates its validation and live change with visible labels", async () => {
  const source = await readFile(new URL("../src/PaymentModal.jsx", import.meta.url), "utf8");
  assert.match(source, /aria-describedby=\{error \? "cash-amount-error"/);
  assert.match(source, /id="cash-amount-error"[^>]*role="alert"/);
  assert.match(source, /id="cash-change-label">Vuelto</);
  assert.match(source, /<output aria-labelledby="cash-change-label">/);
});

test("web fiscal choice is modal and gives the internal sale a separate button", async () => {
  const source = await readFile(new URL("../src/web/FiscalPaymentDialog.jsx", import.meta.url), "utf8");
  assert.match(source, /<dialog ref=\{dialog\}[^>]*aria-labelledby=\{titleId\}[^>]*onCancel=/s);
  assert.match(source, /element\.showModal\(\)/);
  assert.match(source, /<h2 id=\{titleId\}/);
  // Botón 2 has no connection with ARCA/AFIP: it confirms the sale and offers a common ticket or none.
  assert.match(source, /<button type="button" onClick=\{\(\) => setStep\("internal"\)\}>Venta sin factura electrónica<\/button>/);
  assert.match(source, /onConfirmInternalSale\(false\)\}>Confirmar venta sin imprimir/);
  assert.match(source, /onConfirmInternalSale\(true\)\}>[^]*Confirmar e imprimir/);
});
