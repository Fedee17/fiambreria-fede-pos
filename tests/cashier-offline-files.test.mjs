import assert from "node:assert/strict";
import test from "node:test";
import { cashierFiles } from "../scripts/cashier-offline-plugin.mjs";

const bundle = (fonts) => ({
  "assets/cashier-1.js": {
    type: "chunk", isEntry: true, name: "cashier", fileName: "assets/cashier-1.js", imports: ["assets/shared-1.js"],
    viteMetadata: { importedCss: new Set(["assets/cashier-1.css"]), importedAssets: new Set(["assets/logo-1.png", ...fonts]) },
  },
  "assets/shared-1.js": { type: "chunk", name: "shared", fileName: "assets/shared-1.js" },
  "assets/desktop-1.js": { type: "chunk", isEntry: true, name: "desktop", fileName: "assets/desktop-1.js" },
});

test("Caja keeps its code, styles, logo and Latin letters for offline use, whatever the typeface", () => {
  assert.deepEqual(cashierFiles(bundle([
    "assets/schibsted-grotesk-latin-400-normal-1.woff2", "assets/schibsted-grotesk-latin-400-normal-1.woff",
    "assets/schibsted-grotesk-latin-ext-400-normal-1.woff2",
  ])), ["assets/cashier-1.css", "assets/cashier-1.js", "assets/logo-1.png", "assets/schibsted-grotesk-latin-400-normal-1.woff2", "assets/shared-1.js"]);
});

test("a build without the letters of Caja fails instead of publishing it", () => {
  assert.throws(() => cashierFiles(bundle([])), /Falta la letra de Caja/);
});
