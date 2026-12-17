import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDatabase, initializeDatabase } from "../electron/database/database.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { registerRepositoryIpcHandlers } from "../electron/ipcHandlers.mjs";
import { createServices } from "../electron/services/index.mjs";
import { buildCombinedPaymentPlan, buildSinglePaymentPlan, saleItemsSubtotalCents } from "../src/data/paymentLogic.js";
import { buildInternalSaleInput } from "../src/data/saleFinalization.js";

const productFixture = (patch) => ({
  barcode: "",
  category: "Sin clasificar",
  importedCost: 60,
  averageCost: 60,
  gainPercent: 25,
  controlsStock: true,
  active: true,
  ...patch,
});

function withDatabase(work) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pos-internal-sale-"));
  try {
    const db = initializeDatabase({ userDataPath: root });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories);
    services.products.saveProduct(productFixture({ id: "TEST-unit", internalCode: "TEST-UNIT", name: "TEST-Producto unidad", unitType: "unit", salePrice: 1500, stock: 10 }));
    services.products.saveProduct(productFixture({ id: "TEST-kg", internalCode: "TEST-KG", name: "TEST-Producto kg", unitType: "kg", salePrice: 12345.67, stock: 5 }));
    return work({ db, repositories, services });
  } finally {
    closeDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// A cart as the cashier screen holds it: floats for qty and price.
const cart = () => ({
  id: 7,
  owner: "Fede",
  customer: "Consumidor final",
  items: [
    { productId: "TEST-unit", qty: 2, unitPrice: 1500 },
    { productId: "TEST-kg", qty: 0.333, unitPrice: 12345.67 },
  ],
});

function cashRequest(sale = cart(), checkoutId = "sale-7-pending-1-n") {
  const subtotalCents = saleItemsSubtotalCents(sale.items);
  const plan = buildSinglePaymentPlan({ subtotalCents, method: "cash", cashReceivedCents: subtotalCents + 1000 });
  return buildInternalSaleInput({ sale, paymentResult: plan, checkoutId, visibleNumber: "#0007" });
}

const counts = (db) => Object.fromEntries(["sales", "sale_items", "sale_payments", "stock_movements"]
  .map((table) => [table, db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c]));

test("screen subtotal rounds each line once, exactly like SQLite", () => {
  // 0.333 kg × $12.345,67 = $4.111,108... → $4.111,11 ; plus 2 × $1.500
  assert.equal(saleItemsSubtotalCents(cart().items), 300000 + 411111);
});

test("botón 2 saves sale, items, payment, stock and movements in SQLite", () => withDatabase(({ db, repositories, services }) => {
  const result = services.sales.finalizeInternalSale(cashRequest());
  assert.equal(result.duplicate, false);

  const sale = repositories.sales.getComplete("sale-sale-7-pending-1-n");
  assert.equal(sale.status, "finalized");
  assert.equal(sale.finalizationPath, "N");
  assert.equal(sale.owner, "Fede");
  assert.equal(sale.visibleNumber, "#0007");
  assert.equal(sale.subtotal, 7111.11);
  assert.equal(sale.total, 7111.11);
  assert.equal(sale.items.length, 2);
  assert.deepEqual(sale.payments.map((p) => [p.method, p.amount]), [["cash", 7111.11]]);

  assert.equal(repositories.products.get("TEST-unit").stock, 8);
  assert.equal(repositories.products.get("TEST-kg").stock, 4.667);
  assert.equal(counts(db).stock_movements, 2);
  assert.equal(Object.values(db.prepare("PRAGMA integrity_check").get())[0], "ok");
}));

test("retrying botón 2 (double click or error) never duplicates sale, payment or stock", () => withDatabase(({ db, repositories, services }) => {
  services.sales.finalizeInternalSale(cashRequest());
  const before = counts(db);
  const retry = services.sales.finalizeInternalSale(cashRequest());
  assert.equal(retry.duplicate, true);
  assert.deepEqual(counts(db), before);
  assert.equal(repositories.products.get("TEST-unit").stock, 8);
}));

test("discount and surcharge go only to the matching payment part", () => withDatabase(({ repositories, services }) => {
  const sale = { ...cart(), items: [{ productId: "TEST-unit", qty: 30, unitPrice: 1500 }] }; // $45.000 ≥ discount threshold
  const subtotalCents = saleItemsSubtotalCents(sale.items);
  const plan = buildCombinedPaymentPlan({ subtotalCents, firstMethod: "cash", secondMethod: "credit", firstAmountCents: 4_000_000 });
  services.sales.finalizeInternalSale(buildInternalSaleInput({ sale, paymentResult: plan, checkoutId: "combined-1" }));
  const saved = repositories.sales.getComplete("sale-combined-1");
  assert.deepEqual(saved.payments.map((p) => [p.method, p.amount, p.discount, p.surcharge]),
    [["cash", 36000, 4000, 0], ["credit", 5500, 0, 500]]);
  assert.equal(saved.total, 41500);
}));

test("botón 2 rejects altered amounts and leaves nothing written", () => withDatabase(({ db, repositories, services }) => {
  const tampered = cashRequest();
  tampered.payment.totalCents -= 100;
  tampered.payment.payments[0].payableAmountCents -= 100;
  assert.throws(() => services.sales.finalizeInternalSale(tampered), /cambiaron/);

  const wrongPrice = cashRequest();
  wrongPrice.items[0].unitPriceCents = 1;
  assert.throws(() => services.sales.finalizeInternalSale(wrongPrice), /cambiaron/);

  const fractionalUnits = cashRequest();
  fractionalUnits.items[0].quantityMilli = 1500;
  assert.throws(() => services.sales.finalizeInternalSale(fractionalUnits), /entera/);

  const unknown = cashRequest();
  unknown.items[0].productId = "no-existe";
  assert.throws(() => services.sales.finalizeInternalSale(unknown), /inexistente/);

  assert.deepEqual(counts(db), { sales: 0, sale_items: 0, sale_payments: 0, stock_movements: 0 });
  assert.equal(repositories.products.get("TEST-unit").stock, 10);
}));

test("a failure after stock changes rolls back the whole sale", () => withDatabase(({ db, repositories, services }) => {
  const prepared = cashRequest();
  assert.throws(() => services.sales.finalizeCommercialSale({
    id: "sale-rollback", idempotencyKey: "rollback", ownerName: "Fede", finalizationPath: "N",
    items: prepared.items.map((item) => ({ productId: item.productId, quantity: item.quantityMilli / 1000, unitPrice: item.unitPriceCents / 100 })),
    payments: [{ method: "cash", amount: 7111.11 }],
  }, { simulateFailureAfterStock: true }), /Simulated/);
  assert.deepEqual(counts(db), { sales: 0, sale_items: 0, sale_payments: 0, stock_movements: 0 });
  assert.equal(repositories.products.get("TEST-unit").stock, 10);
}));

test("botón 2 IPC only accepts requests from the app's own window", () => withDatabase(({ db }) => {
  const handlers = new Map();
  registerRepositoryIpcHandlers.trustedSender = (event) => event.trusted === true;
  try {
    registerRepositoryIpcHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, db);
    const finalize = handlers.get("repositories:sales:finalizeInternal");
    assert.throws(() => finalize({ trusted: false }, cashRequest()), /no permitida/);
    assert.equal(counts(db).sales, 0);
    assert.equal(finalize({ trusted: true }, cashRequest()).duplicate, false);
    assert.equal(counts(db).sales, 1);
  } finally {
    delete registerRepositoryIpcHandlers.trustedSender;
  }
}));
