import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const componentFiles = ["App.jsx", "FiscalInvoiceModal.jsx", "FiscalHistoryModal.jsx"];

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
