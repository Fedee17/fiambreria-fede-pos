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
