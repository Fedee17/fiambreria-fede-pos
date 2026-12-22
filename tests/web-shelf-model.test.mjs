import assert from "node:assert/strict";
import test from "node:test";
import { recentlySold, rememberSold, shelfProducts } from "../src/web/shelfModel.js";

const monday = new Date("2026-12-21T15:00:00Z");
const product = (id, extra) => ({ id, name: id, unit_type: "unit", barcode: null, ...extra });
const ids = (offers) => offers.map((offer) => offer.product.id);

function memory(initial) {
  const saved = new Map(initial);
  return { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
}

test("the shelf starts with what the reader cannot find", () => {
  const products = [
    product("TEST-A", { barcode: "7790000000011" }),
    product("TEST-B"),
    product("TEST-C", { unit_type: "kg" }),
    product("TEST-D", { barcode: "7790000000028", promotions: [{ id: "p1", kind: "percent", percent_bp: 1000 }] }),
    product("TEST-E", { unit_type: "variable" }),
  ];
  assert.deepEqual(ids(shelfProducts(products, [], monday)), ["TEST-D", "TEST-C", "TEST-B", "TEST-A"]);
  assert.deepEqual(ids(shelfProducts(products, ["TEST-A", "TEST-A", "TEST-B"], monday)), ["TEST-B", "TEST-D", "TEST-C", "TEST-A"]);
  assert.deepEqual(ids(shelfProducts(products, [], monday, 2)), ["TEST-D", "TEST-C"]);
});

test("the best sellers go by number of sales and ties keep the name order", () => {
  const products = [product("TEST-C"), product("TEST-B"), product("TEST-A")];
  assert.deepEqual(ids(shelfProducts(products, ["TEST-B", "TEST-C", "TEST-C", "TEST-GONE"], monday)), ["TEST-C", "TEST-B", "TEST-A"]);
  assert.deepEqual(ids(shelfProducts(products, [], monday)), ["TEST-A", "TEST-B", "TEST-C"]);
});

test("the last sales are kept up to a limit and a broken or full storage never fails", () => {
  const storage = memory();
  rememberSold("k", [{ product_id: "TEST-A" }, { product_id: "TEST-B" }], storage);
  rememberSold("k", [{ product_id: "TEST-C" }], storage);
  assert.deepEqual(recentlySold("k", storage), ["TEST-C", "TEST-A", "TEST-B"]);
  rememberSold("k", Array.from({ length: 300 }, (_, index) => ({ product_id: `TEST-${index}` })), storage);
  assert.equal(recentlySold("k", storage).length, 200);
  assert.deepEqual(recentlySold("k", memory([["k", "{"]])), []);
  assert.deepEqual(recentlySold("k", memory([["k", "{}"]])), []);
  assert.doesNotThrow(() => rememberSold("k", [{ product_id: "TEST-A" }], { getItem: () => null, setItem() { throw new Error(); } }));
});
