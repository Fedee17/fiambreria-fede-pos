import assert from "node:assert/strict";
import test from "node:test";
import { isLowStock, productsToRestock } from "../src/web/stockModel.js";

test("Inicio y Stock usan el mismo mínimo inclusivo para las existencias controladas", () => {
  const product = { stock_milli: 1000, stock_min_milli: 1000 };
  assert.equal(isLowStock(product), true);
  assert.equal(isLowStock({ ...product, stock_milli: -1000 }), true);
  assert.equal(isLowStock({ ...product, stock_milli: 1001 }), false);
  assert.equal(isLowStock({ ...product, stock_milli: null }), false);
  assert.equal(isLowStock({ ...product, stock_min_milli: null }), false);
  assert.equal(isLowStock(undefined), false);
});

test("Los accesos de reposición corresponden a productos activos con stock controlado", () => {
  const product = { id: "TEST-01", active: true, stock_milli: 1000, stock_min_milli: 1000 };
  const catalog = [
    product,
    { ...product, id: "TEST-02", active: false },
    { ...product, id: "TEST-03", stock_milli: null },
    { ...product, id: "TEST-04", stock_milli: 1001 },
  ];
  assert.deepEqual(productsToRestock(catalog), [product]);
});
