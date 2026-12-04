import assert from "node:assert/strict";
import test from "node:test";
import { isLowStock } from "../src/web/stockModel.js";

test("Inicio y Stock usan el mismo mínimo inclusivo para las existencias controladas", () => {
  const product = { stock_milli: 1000, stock_min_milli: 1000 };
  assert.equal(isLowStock(product), true);
  assert.equal(isLowStock({ ...product, stock_milli: -1000 }), true);
  assert.equal(isLowStock({ ...product, stock_milli: 1001 }), false);
  assert.equal(isLowStock({ ...product, stock_milli: null }), false);
  assert.equal(isLowStock({ ...product, stock_min_milli: null }), false);
  assert.equal(isLowStock(undefined), false);
});
