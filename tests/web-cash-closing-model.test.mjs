import assert from "node:assert/strict";
import test from "node:test";
import { closingPlan, countedBills, defaultLeft, methodDifferences } from "../src/web/cashClosingModel.js";

const billValues = [20000, 10000, 2000, 1000, 500, 200, 100, 50, 20, 10];
const status = (settings = {}, figures = {}) => ({
  settings: { cash_count: "total", check_methods: false, bill_values: billValues, ...settings },
  figures: { opening_cents: 1000000, expected_cash_cents: 5000000, methods: [], ...figures },
});
const form = (values = {}) => ({ counted: "", bills: {}, coins: "", left: null, methods: {}, ...values });

test("bills are counted in units and coins as an amount", () => {
  assert.deepEqual(countedBills({ 20000: "2", 100: "3", 50: "0" }, "12,50", billValues),
    { cents: 4030000 + 1250, counts: { 20000: 2, 100: 3, coins: 1250 } });
  assert.equal(countedBills({}, "", billValues).cents, null);
  assert.throws(() => countedBills({ 1000: "1,5" }, "", billValues), /billetes de \$1\.000/);
});

test("the drawer keeps its starting fund by default, never more than what was counted", () => {
  assert.equal(defaultLeft(1000000, 4000000), 1000000);
  assert.equal(defaultLeft(1000000, 300000), 300000);
  const plan = closingPlan(status(), form({ counted: "49.000" }));
  assert.deepEqual(plan, { counted_cents: 4900000, bills: null, methods: null, left_cents: 1000000,
    taken_cents: 3900000, difference_cents: -100000 });
  assert.equal(closingPlan(status(), form({ counted: "49.000", left: "" })).left_cents, 0);
  assert.throws(() => closingPlan(status(), form({ counted: "100", left: "200" })), /más de lo que se contó/);
  assert.equal(closingPlan(status(), form()), null);
});

test("the other methods start at what the system expects", () => {
  const plan = closingPlan(status({ check_methods: true }, { methods: [
    { method: "cash", paid_cents: 1, refunded_cents: 0 },
    { method: "debit", paid_cents: 30000, refunded_cents: 5000 },
    { method: "qr", paid_cents: 1000, refunded_cents: 0 },
  ] }), form({ counted: "50000", methods: { qr: "9" } }));
  assert.deepEqual(plan.methods, { debit: 25000, qr: 900 });
  assert.equal(plan.difference_cents, 0);
});

test("methodDifferences lists only the checked methods that do not match", () => {
  const figures = { methods: [
    { method: "cash", paid_cents: 900, refunded_cents: 0 },
    { method: "debit", paid_cents: 310000, refunded_cents: 10000 },
    { method: "qr", paid_cents: 5000, refunded_cents: 0 },
  ] };
  assert.deepEqual(methodDifferences(figures, null), []);
  assert.deepEqual(methodDifferences(figures, { debit: 290000, qr: 5000 }), [{ method: "debit", cents: -10000 }]);
});
