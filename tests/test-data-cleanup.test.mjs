import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDatabase, initializeDatabase } from "../electron/database/database.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { createServices } from "../electron/services/index.mjs";
import { getProductPreservationSnapshot, getTestDataCleanupCounts } from "../electron/services/testDataCleanupService.mjs";
import { cleanFallbackSnapshot } from "../src/data/fallbackCleanup.js";
import { MOVEMENTS_KEY, PURCHASES_KEY, STORAGE_KEY, SUPPLIERS_KEY } from "../src/data/inventoryStore.js";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pos-test-data-cleanup-"));
}

function cleanup(dir) {
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true });
}

const productDraft = (patch = {}) => ({
  id: patch.id ?? "product-cleanup",
  internalCode: patch.internalCode ?? "CLEAN-1",
  barcode: patch.barcode ?? "779000000001",
  name: patch.name ?? "Producto limpieza",
  category: patch.category ?? "Sin clasificar",
  unitType: patch.unitType ?? "unit",
  salePrice: patch.salePrice ?? 1500,
  importedCost: patch.importedCost ?? 1000.123456,
  averageCost: patch.averageCost ?? 1000.123456,
  lastPurchaseCost: patch.lastPurchaseCost ?? 1000.123456,
  gainPercent: patch.gainPercent ?? 25,
  stock: patch.stock ?? 10,
  stockMin: patch.stockMin ?? 2,
  importedStock: patch.importedStock ?? 0,
  controlsStock: patch.controlsStock ?? true,
  isGeneric: patch.isGeneric ?? false,
  active: true,
  costPendingReview: true,
});

function seedTestData({ db, repositories, services }) {
  const owner = repositories.owners.ensureByName("Fede");
  const product = repositories.products.save(productDraft());
  const supplier = services.suppliers.saveSupplier({ id: "supplier-cleanup", name: "Proveedor prueba", cuit: "", active: true });
  services.purchases.confirmPurchase({
    id: "purchase-cleanup",
    idempotencyKey: "idem-purchase-cleanup",
    supplierId: supplier.id,
    supplier: supplier.name,
    supplierNameSnapshot: supplier.name,
    date: "2026-08-19",
    docType: "invoice_a",
    point: "2",
    number: "22",
    ownerName: owner.name,
    items: [{ id: "purchase-cleanup-line-1", productId: product.id, quantity: 3, cost: 1200.654321, gainPercent: 25 }],
  });
  services.sales.finalizeCommercialSale({
    id: "sale-cleanup",
    visibleNumber: "#CLEAN",
    ownerName: owner.name,
    idempotencyKey: "sale-cleanup-idempotency",
    items: [{ id: "sale-cleanup-line-1", productId: product.id, quantity: 1, unitPrice: 1500 }],
    payments: [{ id: "sale-cleanup-payment-1", method: "cash", amount: 1500 }],
  });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM suppliers").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM purchases").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM purchase_items").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM stock_movements").get().count, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sales").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sale_payments").get().count, 1);
}

test("test data cleanup backs up, preserves products and sales, and removes only authorized data", () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    seedTestData({ db, repositories, services });

    const beforeProducts = getProductPreservationSnapshot(db);
    const result = services.testDataCleanup.run();
    const afterProducts = getProductPreservationSnapshot(db);
    const counts = getTestDataCleanupCounts(db);

    assert.equal(result.completed, true);
    assert.equal(result.integrity, "ok");
    assert.equal(result.before.products, 1);
    assert.equal(result.before.suppliers, 1);
    assert.equal(result.after.suppliers, 0);
    assert.deepEqual(afterProducts, beforeProducts);
    assert.deepEqual(counts, {
      products: 1,
      productsWithStock: 0,
      suppliers: 0,
      purchases: 0,
      purchaseItems: 0,
      stockMovements: 0,
      sales: 1,
      saleItems: 1,
      salePayments: 1,
    });
    assert.equal(repositories.products.get("product-cleanup").averageCost, 1046.399581);
    assert.equal(repositories.products.get("product-cleanup").salePrice, 1500.82);
    assert.equal(repositories.sales.getComplete("sale-cleanup").payments.length, 1);

    const technicalBackups = services.backups.list({ technical: true });
    assert.ok(technicalBackups.some((backup) => backup.type === "pre-test-data-cleanup" && backup.status === "ok"));
    assert.equal(services.backups.verify(result.backup.id).status, "Correcta");
    assert.equal(db.prepare("SELECT value FROM app_metadata WHERE key = 'test_data_cleanup_result'").get().value, "ok");
  } finally {
    cleanup(dir);
  }
});

test("test data cleanup rolls back on failure and keeps the previous backup", () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    seedTestData({ db, repositories, services });
    const beforeCounts = getTestDataCleanupCounts(db);
    const beforeProducts = getProductPreservationSnapshot(db);

    assert.throws(() => services.testDataCleanup.run({ simulateFailure: true }), /Fallo simulado/);
    assert.deepEqual(getTestDataCleanupCounts(db), beforeCounts);
    assert.deepEqual(getProductPreservationSnapshot(db), beforeProducts);
    assert.ok(services.backups.list({ technical: true }).some((backup) => backup.type === "pre-test-data-cleanup" && backup.status === "ok"));
  } finally {
    cleanup(dir);
  }
});

test("fallback web cleanup creates a JSON backup and preserves product properties except current stock", () => {
  const originalProducts = [
    { id: "p1", internalCode: "1", name: "Producto A", salePrice: 10, averageCost: 4.123456, stock: 7, unitType: "unit" },
    { id: "p2", internalCode: "2", name: "Producto B", salePrice: null, averageCost: 0, stock: -3, unitType: "kg" },
  ];
  const raw = {
    [STORAGE_KEY]: JSON.stringify(originalProducts),
    [SUPPLIERS_KEY]: JSON.stringify([{ id: "s1", name: "Proveedor" }]),
    [PURCHASES_KEY]: JSON.stringify([{ id: "c1" }]),
    [MOVEMENTS_KEY]: JSON.stringify([{ id: "m1" }]),
    "pos-fiambreria.sales.v1": JSON.stringify([{ id: "sale-keep" }]),
  };

  const result = cleanFallbackSnapshot(raw);
  assert.equal(result.backup.reason, "pre-test-data-cleanup");
  assert.deepEqual(JSON.parse(result.cleaned[SUPPLIERS_KEY]), []);
  assert.deepEqual(JSON.parse(result.cleaned[PURCHASES_KEY]), []);
  assert.deepEqual(JSON.parse(result.cleaned[MOVEMENTS_KEY]), []);
  assert.equal(result.cleaned["pos-fiambreria.sales.v1"], raw["pos-fiambreria.sales.v1"]);

  const cleanedProducts = JSON.parse(result.cleaned[STORAGE_KEY]);
  assert.deepEqual(cleanedProducts.map((product) => product.stock), [0, 0]);
  assert.equal(cleanedProducts[0].salePrice, originalProducts[0].salePrice);
  assert.equal(cleanedProducts[0].averageCost, originalProducts[0].averageCost);
  assert.equal(cleanedProducts[1].name, originalProducts[1].name);
  assert.deepEqual(result.backup.storage, raw);
});
