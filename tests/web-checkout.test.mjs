import assert from "node:assert/strict";
import test from "node:test";
import {
  checkoutRequest, defaultPayment, matchProducts, paymentPlan, scanProduct, ticketItem, ticketSubtotal,
} from "../src/web/checkoutModel.js";

const unit = { id: "TEST-UNIT", code: "TEST-UNIT", barcode: "TEST-BAR-01", name: "TEST-Jamón", unit_type: "unit", price_cents: 4000005, stock_milli: 1000 };
const weight = { id: "TEST-KG", code: "TEST-KG", barcode: null, name: "TEST-Salame", unit_type: "kg", price_cents: 19, stock_milli: null };

test("Caja encuentra nombres sin diferencias de acento y prioriza código exacto al escanear", () => {
  assert.deepEqual(matchProducts([unit, weight], "jamon"), [unit]);
  assert.equal(scanProduct(matchProducts([unit, weight], "test-bar-01"), "test-bar-01"), unit);
  assert.equal(scanProduct(matchProducts([unit, weight], "test"), "test"), null);
  assert.equal(scanProduct([unit], " "), null);
});

test("Caja calcula unidad y peso con half-up y detecta stock insuficiente", () => {
  const one = ticketItem(unit, "1");
  const half = ticketItem(weight, "0,500");
  assert.equal(half.milli, 500);
  assert.equal(half.subtotal, 10);
  assert.equal(ticketSubtotal([one, half]), 4000015);
  assert.equal(ticketItem(unit, "2").insufficient, true);
  assert.equal(half.insufficient, false);
  assert.throws(() => ticketItem(unit, "0,500"), /entera/);
  assert.throws(() => ticketItem(weight, "0,0001"), /tres decimales/);
});

test("el payload combinado lleva partes base y stock confirmado, con vuelto solo en efectivo simple", () => {
  const lines = [ticketItem(unit, "2"), ticketItem(weight, "0,500")];
  const subtotal = ticketSubtotal(lines);
  const combined = { ...defaultPayment, combined: true, second: "credit", firstAmount: "40000,05", cashReceived: "1" };
  const plan = paymentPlan(subtotal, combined);
  const request = checkoutRequest("TEST-REQUEST", lines, combined, plan, true);
  assert.equal(request.p_first_base_cents, 4000005);
  assert.equal(request.p_second_method, "credit");
  assert.equal(request.p_cash_received_cents, null);
  assert.deepEqual(request.p_items.map((item) => item.stock_ack_milli), [1000, null]);
  assert.ok(plan.payments.every((part) => part.changeCents === undefined));
  const cash = { ...defaultPayment, cashReceived: "50000" };
  const simple = paymentPlan(4000015, cash);
  assert.equal(simple.payments[0].changeCents, 1399987);
  assert.equal(checkoutRequest("TEST-REQUEST", lines, cash, simple, false).p_cash_received_cents, 5000000);
});
