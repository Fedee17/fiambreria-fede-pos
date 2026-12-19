import assert from "node:assert/strict";
import test from "node:test";
import { buildCombinedPaymentPlan, buildSinglePaymentPlan } from "../src/data/paymentLogic.js";
import {
  canStillRegister, chargedSale, discountQueued, enqueueSale, notAnswered, readQueue, registerQueue,
} from "../src/web/offlineSales.js";

const key = "TEST-COLA";
const entry = (id, milli = 1000) => ({
  request: { p_request_id: id, p_sold_at: "2026-12-24T12:00:00.000Z", p_items: [{ product_id: "TEST-P", quantity_milli: milli }] },
});
const ids = (storage) => readQueue(storage, key).map(({ request }) => request.p_request_id);

function memory(entries = []) {
  const data = new Map();
  const storage = { getItem: (name) => data.get(name) ?? null, setItem: (name, value) => data.set(name, value) };
  entries.forEach((saved) => enqueueSale(storage, key, saved));
  return storage;
}

test("las ventas sin conexión se registran en orden y salen de la PC recién con la respuesta", async () => {
  const storage = memory([entry("a"), entry("b"), entry("a")]);
  assert.deepEqual(ids(storage), ["a", "b"]);
  const sent = [];
  const cut = await registerQueue({ storage, key, send: async ({ p_request_id: id }) => {
    sent.push(id);
    if (id === "b") throw new TypeError("Failed to fetch");
    return { data: { id: "TEST-VENTA" } };
  } });
  assert.ok(cut);
  assert.deepEqual(sent, ["a", "b"]);
  assert.deepEqual(ids(storage), ["b"]);

  const done = await registerQueue({ storage, key, send: async () => {
    // A sale charged while the previous one travels is kept.
    enqueueSale(storage, key, entry("c"));
    return { data: { id: "TEST-VENTA" } };
  } });
  assert.equal(done, null);
  assert.deepEqual(ids(storage), ["c"]);
});

test("una respuesta vacía o una sesión vencida conserva la venta y frena el envío", async () => {
  for (const answer of [{}, { data: null }, { error: { code: "42501" } }, { error: { code: "PGRST301" } }, { error: { code: "57014" } }, { error: { message: "upstream" } }]) {
    const storage = memory([entry("a"), entry("b")]);
    let calls = 0;
    assert.ok(await registerQueue({ storage, key, send: async () => { calls += 1; return answer; } }));
    assert.equal(calls, 1);
    assert.deepEqual(ids(storage), ["a", "b"]);
  }
});

test("una venta rechazada queda a la vista, no frena a las demás y se puede reintentar", async () => {
  const storage = memory([entry("a"), entry("b")]);
  let reject = true;
  const send = async ({ p_request_id: id }) => id === "a" && reject ? { error: { code: "22023" } } : { data: { id } };
  assert.equal(await registerQueue({ storage, key, send }), null);
  assert.deepEqual(readQueue(storage, key).map(({ rejected }) => rejected), ["22023"]);
  reject = false;
  await registerQueue({ storage, key, send });
  assert.deepEqual(ids(storage), ["a"]);
  await registerQueue({ storage, key, send, retryRejected: true });
  assert.deepEqual(ids(storage), []);
});

test("la pestaña que perdió Caja no toca la lista y una lista dañada no se reemplaza", async () => {
  const storage = memory([entry("a")]);
  const controller = new AbortController();
  await registerQueue({ storage, key, signal: controller.signal, send: async () => { controller.abort(); return { data: { id: "a" } }; } });
  assert.deepEqual(ids(storage), ["a"]);
  for (const damaged of ["{", "{}", "[{}]"]) {
    storage.setItem(key, damaged);
    assert.throws(() => enqueueSale(storage, key, entry("b")));
    assert.equal(storage.getItem(key), damaged);
  }
});

test("un cobro se guarda solo si el servidor no llegó a evaluarlo", () => {
  for (const failure of [undefined, {}, { code: "" }, new TypeError("Failed to fetch"), { code: "42501" }, { code: "PGRST303" }]) {
    assert.equal(notAnswered(failure), true);
  }
  for (const code of ["P1001", "P1002", "22023", "23505"]) {
    assert.equal(notAnswered({ code }), false);
    assert.equal(canStillRegister({ code }), false);
  }
});

test("el stock a la vista descuenta lo cobrado sin conexión y el ticket sale sin consultar al servidor", () => {
  const product = { id: "TEST-P", name: "TEST-Queso", unit_type: "kg", price_cents: 4000000, stock_milli: 1500 };
  const loose = { ...product, id: "TEST-Q", stock_milli: null };
  const queue = [entry("a"), entry("b"), { ...entry("c"), rejected: "22023" }];
  assert.deepEqual(discountQueued([product, loose], queue).map(({ stock_milli: stock }) => stock), [-500, null]);
  const items = [{ product, milli: 1000, subtotal: 4000000 }];
  const soldAt = "2026-12-24T12:00:00.000Z";
  const cash = chargedSale(items, buildSinglePaymentPlan({ subtotalCents: 4000000, method: "cash", cashReceivedCents: 3700000 }), soldAt);
  assert.equal(cash.total_cents, 3600000);
  assert.equal(cash.change_cents, 100000);
  assert.deepEqual(cash.payments, [{ method: "cash", payable_cents: 3600000 }]);
  const combined = chargedSale(items, buildCombinedPaymentPlan({
    subtotalCents: 4000000, firstMethod: "cash", secondMethod: "credit", firstAmountCents: 1000000,
  }), soldAt);
  assert.equal(combined.cash_received_cents, null);
  assert.deepEqual(combined.payments, [{ method: "cash", payable_cents: 1000000 }, { method: "credit", payable_cents: 3300000 }]);
});
