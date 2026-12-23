import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const source = new URL("../src/web/serviceWorker.js", import.meta.url);

// The files Caja needs to open without connection: its code, styles, logo and the Latin letters.
export function cashierFiles(bundle) {
  const entry = Object.values(bundle).find((file) => file.type === "chunk" && file.isEntry && file.name === "cashier");
  if (!entry) throw new Error("Falta la entrada de Caja en la compilación.");
  const files = new Set();
  const visit = (name) => {
    if (files.has(name)) return;
    files.add(name);
    const { imports = [], dynamicImports = [], viteMetadata } = bundle[name] ?? {};
    [...imports, ...dynamicImports].forEach(visit);
    viteMetadata?.importedCss.forEach((file) => files.add(file));
    viteMetadata?.importedAssets.forEach((file) => files.add(file));
  };
  visit(entry.fileName);
  // Whatever the typeface is: a change of font must not leave Caja without letters offline.
  const isLatinFont = (file) => /-latin-\d+-normal.*\.woff2$/.test(file);
  if (![...files].some(isLatinFont)) throw new Error("Falta la letra de Caja para usarla sin conexión.");
  return [...files].filter((file) => !/\.woff2?$/.test(file) || isLatinFont(file)).sort();
}

export function cashierOffline() {
  return {
    name: "cashier-offline",
    apply: "build",
    enforce: "post",
    async generateBundle(_options, bundle) {
      const files = cashierFiles(bundle);
      const worker = await readFile(source, "utf8");
      const html = bundle["caja/index.html"]?.source ?? "";
      const version = createHash("sha256").update(JSON.stringify([files, html, worker])).digest("hex").slice(0, 12);
      this.emitFile({
        type: "asset",
        fileName: "caja/sw.js",
        source: `const VERSION = ${JSON.stringify(version)};\nconst FILES = ${JSON.stringify(files.map((file) => `../${file}`))};\n${worker}`,
      });
    },
  };
}
