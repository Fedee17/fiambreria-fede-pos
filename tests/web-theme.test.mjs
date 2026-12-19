import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const css = await readFile(new URL("../src/web/web.css", import.meta.url), "utf8");
const colors = Object.fromEntries([...css.matchAll(/--([a-z-]+): #(\w{6});/g)]
  .map(([, name, color]) => [name, color]));

function luminance(hex) {
  const rgb = hex.match(/../g).map((channel) => parseInt(channel, 16) / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

test("La paleta del POS web preserva contraste de texto, campos y foco", () => {
  for (const [foreground, background, minimum = 4.5] of [
    ["ink", "canvas"], ["ink", "paper"], ["muted", "paper"], ["muted", "canvas"],
    ["on-accent", "accent"], ["on-accent", "accent-strong"], ["accent-strong", "accent-soft"],
    ["danger", "paper"], ["warning-ink", "warning-paper"], ["success-ink", "success-paper"],
    ["focus", "paper", 3], ["focus", "canvas", 3], ["field-border", "paper", 3],
  ]) {
    assert.ok(colors[foreground] && colors[background], `${foreground} / ${background}: falta un color`);
    const [dark, light] = [luminance(colors[foreground]), luminance(colors[background])].sort((a, b) => a - b);
    const ratio = (light + 0.05) / (dark + 0.05);
    assert.ok(ratio >= minimum, `${foreground} / ${background}: ${ratio.toFixed(2)} < ${minimum}`);
  }
});
