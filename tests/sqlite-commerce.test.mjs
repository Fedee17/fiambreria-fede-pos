import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { closeDatabase, initializeDatabase } from "../electron/database/database.mjs";
import { runMigrations, SCHEMA_VERSION } from "../electron/database/migrations.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import {
  costToMicros,
  MAX_SAFE_COST,
  microsToCost,
  quantityToMilli,
  sumSafeIntegers,
  weightedAverageMicros,
} from "../electron/database/valueConverters.mjs";
import { registerRepositoryIpcHandlers } from "../electron/ipcHandlers.mjs";
import { createServices } from "../electron/services/index.mjs";

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pos-sqlite-commerce-"));
}

function withDatabase(work) {
  const root = tempRoot();
  try {
    const db = initializeDatabase({ userDataPath: root });
    return work(db, createRepositories(db), createServices(db, createRepositories(db)));
  } finally {
    closeDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const baseProduct = (patch = {}) => ({
  id: patch.id ?? "prod-1",
  internalCode: patch.internalCode ?? "10",
  barcode: patch.barcode ?? "",
  name: patch.name ?? "Leche",
  category: "Sin clasificar",
  unitType: patch.unitType ?? "unit",
  salePrice: patch.salePrice ?? 100,
  importedCost: patch.averageCost ?? 60,
  averageCost: patch.averageCost ?? 60,
  lastPurchaseCost: patch.lastPurchaseCost ?? null,
  gainPercent: patch.gainPercent ?? 25,
  stock: patch.stock ?? 10,
  controlsStock: patch.controlsStock ?? true,
  active: true,
});

test("cost converters use millionths of pesos with safe integer validation", () => {
  assert.equal(costToMicros(1), 1_000_000);
  assert.equal(microsToCost(1_000_000), 1);
  assert.equal(costToMicros(123.456789), 123_456_789);
  assert.equal(microsToCost(123_456_789), 123.456789);
  assert.equal(costToMicros(0), 0);
  assert.equal(microsToCost(0), 0);
  assert.equal(costToMicros(1.1234564), 1_123_456);
  assert.equal(costToMicros(1.1234565), 1_123_457);
  assert.throws(() => costToMicros(-0.01), /cannot be negative/);
  assert.throws(() => costToMicros(Number.NaN), /finite/);
  assert.throws(() => costToMicros(Number.POSITIVE_INFINITY), /finite/);
  assert.throws(() => costToMicros(MAX_SAFE_COST + 1), /safe integer/);
  assert.equal(Number.isSafeInteger(costToMicros(MAX_SAFE_COST)), true);
  assert.equal(MAX_SAFE_COST, Math.floor(Number.MAX_SAFE_INTEGER / 1_000_000));
});

test("weighted average cost keeps the same six-decimal scale", () => {
  const result = weightedAverageMicros(
    quantityToMilli(2),
    costToMicros(100.111111),
    quantityToMilli(1),
    costToMicros(200.222222),
  );
  assert.equal(result, 133_481_481);
  assert.equal(microsToCost(result), 133.481481);
});

test("safe integer sums reject aggregate monetary overflow", () => {
  assert.equal(sumSafeIntegers([100, 200, -50], "El total"), 250);
  assert.throws(() => sumSafeIntegers([Number.MAX_SAFE_INTEGER, 1], "El total"), /fuera del rango seguro/);
});

test("cost values persist and read back exactly from a temporary database", () => withDatabase((_db, repositories) => {
  const product = repositories.products.save(baseProduct({
    id: "prod-cost-scale",
    internalCode: "501",
    name: "Costo exacto",
    averageCost: 123.456789,
    stock: 1,
  }));
  assert.equal(product.averageCost, 123.456789);
  assert.equal(repositories.products.getRow(product.id).average_cost_micros, 123_456_789);
}));

test("commercial migration upgrades schema 1 through suppliers schema and does not rerun", () => {
  const root = tempRoot();
  const dbPath = path.join(root, "data", "business.sqlite");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE app_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO schema_migrations (version, name) VALUES (1, 'create_app_metadata');
      INSERT INTO app_metadata (key, value) VALUES ('schema_version', '1');
    `);
    runMigrations(db);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get().count, SCHEMA_VERSION);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'products'").get().name, "products");
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'suppliers'").get().name, "suppliers");
    assert.ok(db.prepare("PRAGMA table_info(purchases)").all().some((column) => column.name === "supplier_id"));
    assert.ok(db.prepare("PRAGMA table_info(purchases)").all().some((column) => column.name === "idempotency_key"));
    assert.ok(db.prepare("PRAGMA table_info(products)").all().some((column) => column.name === "last_purchase_cost_micros"));
    assert.ok(db.prepare("PRAGMA table_info(purchase_items)").all().some((column) => column.name === "sale_price_after_cents"));
    runMigrations(db);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get().count, SCHEMA_VERSION);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("commercial repositories and services preserve exact values and transactional behavior", () => withDatabase((db, repositories, services) => {
  assert.equal(SCHEMA_VERSION, 6);
  const fede = repositories.owners.ensureByName("Fede");
  const product = repositories.products.save(baseProduct({ barcode: "7791", salePrice: 1.1, averageCost: 0.333333, stock: 0.3, unitType: "kg" }));
  repositories.products.save(baseProduct({ id: "prod-empty-a", internalCode: "11", barcode: "", name: "Sin barra A" }));
  repositories.products.save(baseProduct({ id: "prod-empty-b", internalCode: "12", barcode: "", name: "Sin barra B" }));
  assert.throws(() => repositories.products.save(baseProduct({ id: "dup-code", internalCode: "10", barcode: "7792" })), /UNIQUE/);
  assert.throws(() => repositories.products.save(baseProduct({ id: "dup-bar", internalCode: "13", barcode: "7791" })), /UNIQUE/);
  assert.throws(() => services.products.saveProduct(baseProduct({ id: "dup-code-service", internalCode: "10", barcode: "7793" })), /código interno/);
  assert.throws(() => services.products.saveProduct(baseProduct({ id: "dup-bar-service", internalCode: "18", barcode: "7791" })), /código de barras/);

  const sale = services.sales.finalizeCommercialSale({
    id: "sale-1",
    visibleNumber: "#0001",
    reference: "Mostrador",
    ownerName: "Fede",
    openedAt: "2026-08-16T20:00:00.000Z",
    chargedAt: "2026-08-16T20:01:00.000Z",
    finalizationPath: "OPCIÓN 1",
    fiscalStatus: "arca_pending",
    idempotencyKey: "idem-sale-1",
    items: [
      { id: "sale-1-line-1", productId: product.id, quantity: 0.2, unitPrice: 1.1 },
      { id: "sale-1-line-2", productId: "prod-empty-a", quantity: 3, unitPrice: 2.25 },
    ],
    payments: [
      { method: "cash", amount: 3.3 },
      { method: "transfer", amount: 3.67 },
    ],
  });
  assert.equal(sale.duplicate, false);
  assert.equal(sale.sale.items[0].subtotal, 0.22);
  assert.equal(repositories.products.get(product.id).stock, 0.1);
  assert.equal(quantityToMilli(repositories.products.get(product.id).stock), 100);
  assert.equal(repositories.sales.getComplete("sale-1").payments.length, 2);
  assert.equal(repositories.stockMovements.list({ productId: product.id }).length, 1);

  repositories.products.save({ ...repositories.products.get(product.id), name: "Nombre cambiado", salePrice: 999 });
  const historic = repositories.sales.getComplete("sale-1").items[0];
  assert.equal(historic.name, "Leche");
  assert.equal(historic.unitPrice, 1.1);
  assert.equal(historic.averageCost, 0.333333);

  const duplicate = services.sales.finalizeCommercialSale({
    id: "sale-duplicate",
    ownerName: "Fede",
    idempotencyKey: "idem-sale-1",
    items: [{ productId: product.id, quantity: 0.2, unitPrice: 1.1 }],
    payments: [{ method: "cash", amount: 0.22 }],
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(repositories.products.get(product.id).stock, 0.1);

  assert.throws(() => services.sales.finalizeCommercialSale({
    id: "sale-1",
    ownerName: "Fede",
    idempotencyKey: "idem-sale-1-repeated-id",
    items: [{ productId: product.id, quantity: 0.1, unitPrice: 1.1 }],
    payments: [{ method: "cash", amount: 0.11 }],
  }), /ya fue finalizada/);
  assert.equal(repositories.products.get(product.id).stock, 0.1);
  assert.equal(repositories.sales.get("sale-1").idempotencyKey, "idem-sale-1");

  const inconsistentProduct = repositories.products.save(baseProduct({ id: "prod-inconsistent-sale", internalCode: "17", name: "Venta inconsistente", stock: 4 }));
  assert.throws(() => services.sales.finalizeCommercialSale({
    id: "sale-inconsistent",
    ownerName: "Fede",
    idempotencyKey: "idem-sale-inconsistent",
    items: [{ productId: inconsistentProduct.id, quantity: 2, unitPrice: 10, total: 19 }],
    payments: [{ method: "cash", amount: 19 }],
  }), /total del producto/);
  assert.throws(() => services.sales.finalizeCommercialSale({
    id: "sale-inconsistent",
    ownerName: "Fede",
    idempotencyKey: "idem-sale-inconsistent",
    items: [{ productId: inconsistentProduct.id, quantity: 2, unitPrice: 10 }],
    payments: [{ method: "cash", amount: 19 }],
  }), /importes del pago/);
  assert.equal(repositories.sales.get("sale-inconsistent"), null);
  assert.equal(repositories.products.get(inconsistentProduct.id).stock, 4);
  assert.equal(repositories.stockMovements.list({ productId: inconsistentProduct.id }).length, 0);

  const lowStock = repositories.products.save(baseProduct({ id: "prod-low", internalCode: "14", name: "Stock bajo", stock: 1 }));
  services.sales.finalizeCommercialSale({
    id: "sale-negative",
    ownerName: "Fede",
    idempotencyKey: "idem-negative",
    items: [{ productId: lowStock.id, quantity: 2, unitPrice: 10 }],
    payments: [{ method: "cash", amount: 20 }],
  });
  assert.equal(repositories.products.get(lowStock.id).stock, -1);

  const rollbackProduct = repositories.products.save(baseProduct({ id: "prod-rollback", internalCode: "15", name: "Rollback", stock: 5 }));
  assert.throws(() => services.sales.finalizeCommercialSale({
    id: "sale-fail",
    ownerName: "Fede",
    idempotencyKey: "idem-fail",
    items: [{ productId: rollbackProduct.id, quantity: 2, unitPrice: 10 }],
    payments: [{ method: "cash", amount: 20 }],
  }, { simulateFailureAfterStock: true }), /Simulated/);
  assert.equal(repositories.sales.get("sale-fail"), null);
  assert.equal(repositories.products.get(rollbackProduct.id).stock, 5);

  const supplier = services.suppliers.saveSupplier({ id: "purchase-supplier", name: "Proveedor", active: true });
  const purchaseProduct = repositories.products.save(baseProduct({ id: "prod-purchase", internalCode: "16", name: "Compra", stock: 10, averageCost: 100 }));
  const purchase = services.purchases.confirmPurchase({
    id: "purchase-1",
    idempotencyKey: "idem-purchase-1",
    supplierId: supplier.id,
    date: "2026-08-19",
    docType: "invoice_a",
    point: "4",
    number: "1234",
    ownerName: "Fede",
    items: [{ id: "purchase-1-line-1", productId: purchaseProduct.id, quantity: 5, cost: 160, discount: 0, gainPercent: 25, note: "test" }],
  });
  assert.equal(purchase.purchase.status, "confirmed");
  assert.equal(repositories.products.get(purchaseProduct.id).stock, 15);
  assert.equal(repositories.products.get(purchaseProduct.id).averageCost, 120);
  assert.equal(repositories.products.get(purchaseProduct.id).lastPurchaseCost, 160);
  assert.equal(repositories.products.get(purchaseProduct.id).gainPercent, 25);
  assert.equal(repositories.products.get(purchaseProduct.id).salePrice, 200);
  assert.equal(repositories.purchases.getComplete("purchase-1").items[0].stockMovementId, "purchase-1-stock-purchase-1-line-1");
  assert.equal(repositories.purchases.getComplete("purchase-1").items[0].salePriceBefore, 100);
  assert.equal(repositories.purchases.getComplete("purchase-1").items[0].salePriceAfter, 200);
  assert.equal(repositories.stockMovements.list({ productId: purchaseProduct.id })[0].origin, "purchase");

  const deactivated = services.products.deactivateProduct(product.id);
  assert.equal(deactivated.deactivated, true);
  assert.equal(deactivated.hadHistory, true);
  assert.throws(() => services.products.deactivateProduct("missing-product"), /producto seleccionado ya no existe/);
  assert.equal(repositories.products.get(product.id).active, false);

  assert.throws(() => db.prepare("INSERT INTO sales (id, owner_id, owner_name_snapshot, status, opened_at, created_at, updated_at) VALUES ('bad', 'missing', 'Missing', 'open', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(), /FOREIGN KEY/);

  const fiscal = repositories.fiscal.createDocument({ id: "fiscal-1", saleId: "sale-1", status: "pending", requestPayload: { saleId: "sale-1" } });
  assert.equal(fiscal.status, "pending");
  const outbox = repositories.fiscal.enqueueOutbox({ id: "outbox-1", fiscalDocumentId: "fiscal-1", saleId: "sale-1", payload: { task: "future" } });
  assert.equal(outbox.status, "pending");
  assert.equal(fede.name, "Fede");
}));

test("supplier repository validates CUIT, toggles active state and protects purchase history", () => withDatabase((db, repositories, services) => {
  // CUIT sintético de prueba: no es un valor fiscal real ni un default de producción.
  const supplier = services.suppliers.saveSupplier({ id: "supplier-1", name: "TEST-Proveedor", cuit: "20-11111111-2", phone: "11 0000", email: "test@example.invalid" });
  assert.equal(supplier.cuit, "20111111112");
  assert.throws(() => services.suppliers.saveSupplier({ id: "supplier-invalid", name: "Inválido", cuit: "20-00000000-0" }), /CUIT del proveedor no es válido/);
  assert.throws(() => services.suppliers.saveSupplier({ id: "supplier-invalid-email", name: "Inválido", email: "correo-inválido" }), /email del proveedor no es válido/);
  assert.throws(() => services.suppliers.saveSupplier({ id: "supplier-missing-name", name: "" }), /nombre del proveedor/);
  assert.throws(() => services.suppliers.saveSupplier({ id: "supplier-dup", name: "TEST-Duplicado", cuit: "20-11111111-2" }), /Ya existe un proveedor con ese CUIT/);
  const sameName = services.suppliers.saveSupplier({ id: "supplier-2", name: "TEST-Proveedor", cuit: "", phone: "22" });
  assert.equal(sameName.name, "TEST-Proveedor");
  assert.equal(repositories.suppliers.list({ search: "test-proveedor" }).length, 2);
  assert.equal(services.suppliers.deactivateSupplier(supplier.id).active, false);
  assert.equal(services.suppliers.activateSupplier(supplier.id).active, true);
  assert.throws(() => services.suppliers.deactivateSupplier("missing-supplier"), /proveedor seleccionado ya no existe/);
  assert.throws(() => services.suppliers.activateSupplier("missing-supplier"), /proveedor seleccionado ya no existe/);
  assert.throws(() => services.suppliers.removeSupplier("missing-supplier"), /proveedor seleccionado ya no existe/);

  repositories.owners.ensureByName("Fede");
  const product = repositories.products.save(baseProduct({ id: "supplier-product", internalCode: "601", name: "Producto proveedor", stock: 1 }));
  services.purchases.confirmPurchase({
    id: "supplier-purchase",
    idempotencyKey: "idem-supplier-purchase",
    supplierId: supplier.id,
    supplier: supplier.name,
    supplierNameSnapshot: supplier.name,
    date: "2026-08-19",
    docType: "invoice_a",
    point: "1",
    number: "1",
    ownerName: "Fede",
    items: [{ productId: product.id, quantity: 1, cost: 10, gainPercent: 25 }],
  });
  services.suppliers.saveSupplier({ ...supplier, name: "Nuevo nombre" });
  assert.equal(repositories.purchases.getComplete("supplier-purchase").supplierNameSnapshot, "TEST-Proveedor");
  assert.equal(repositories.suppliers.history(supplier.id).count, 1);
  assert.throws(() => services.suppliers.removeSupplier(supplier.id), /compras asociadas/);
  assert.throws(() => db.prepare("INSERT INTO purchases (id, supplier, supplier_id, supplier_name_snapshot, status, total_cents, created_at, updated_at) VALUES ('bad-supplier', 'Bad', 'missing', 'Bad', 'draft', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(), /FOREIGN KEY/);
}));

test("stock adjustments persist once and reject invalid quantities without side effects", () => withDatabase((_db, repositories, services) => {
  const product = repositories.products.save(baseProduct({ id: "adjust-product", internalCode: "701", name: "TEST Ajuste", stock: 5 }));
  const payload = {
    id: "adjustment-1",
    productId: product.id,
    quantity: 2,
    reason: "Conteo de prueba",
    ownerName: "Fede",
    type: "Ajuste: Inventario inicial",
  };

  const first = services.stock.registerAdjustment(payload);
  assert.equal(first.duplicate, false);
  assert.equal(first.product.stock, 7);
  assert.equal(first.movement.note, "Conteo de prueba");

  const duplicate = services.stock.registerAdjustment(payload);
  assert.equal(duplicate.duplicate, true);
  assert.equal(repositories.products.get(product.id).stock, 7);
  assert.equal(repositories.stockMovements.list({ productId: product.id }).length, 1);
  assert.throws(() => services.stock.registerAdjustment({ ...payload, quantity: 1 }), /otros datos/);

  const removal = services.stock.registerAdjustment({ ...payload, id: "adjustment-2", quantity: -1, reason: "Merma de prueba", type: "Ajuste: Merma" });
  assert.equal(removal.product.stock, 6);
  assert.equal(removal.movement.quantity, -1);

  assert.throws(() => services.stock.registerAdjustment({ ...payload, id: "adjustment-fraction", quantity: 0.5 }), /cantidades enteras/);
  assert.equal(repositories.products.get(product.id).stock, 6);
  assert.equal(repositories.stockMovements.list({ productId: product.id }).length, 2);

  const noStock = repositories.products.save(baseProduct({ id: "adjust-no-stock", internalCode: "702", name: "TEST Sin stock", controlsStock: false }));
  assert.throws(() => services.stock.registerAdjustment({ ...payload, id: "adjustment-no-stock", productId: noStock.id }), /no controla stock/);
  assert.equal(repositories.stockMovements.list({ productId: noStock.id }).length, 0);
}));

test("catalog edits preserve persisted stock and cannot bypass stock movements", () => withDatabase((_db, repositories, services) => {
  const product = repositories.products.save(baseProduct({ id: "catalog-stock", internalCode: "703", name: "TEST Catálogo", stock: 5 }));
  const edited = services.products.saveProduct({ ...product, name: "TEST Catálogo editado", stock: 999 });
  assert.equal(edited.name, "TEST Catálogo editado");
  assert.equal(edited.stock, 5);
  assert.equal(repositories.stockMovements.list({ productId: product.id }).length, 0);

  repositories.products.setStockAndCost(product.id, -1000, repositories.products.getRow(product.id).average_cost_micros);
  const negativeEdited = services.products.saveProduct({ ...repositories.products.get(product.id), name: "TEST Catálogo negativo" });
  assert.equal(negativeEdited.name, "TEST Catálogo negativo");
  assert.equal(negativeEdited.stock, -1);
  assert.equal(repositories.stockMovements.list({ productId: product.id }).length, 0);
}));

test("sale aggregate overflow rolls back before stock or payments are written", () => withDatabase((_db, repositories, services) => {
  const first = repositories.products.save(baseProduct({ id: "sale-overflow-a", internalCode: "705", name: "TEST Venta límite A", stock: 1 }));
  const second = repositories.products.save(baseProduct({ id: "sale-overflow-b", internalCode: "706", name: "TEST Venta límite B", stock: 1 }));
  assert.throws(() => services.sales.finalizeCommercialSale({
    id: "sale-overflow",
    idempotencyKey: "idem-sale-overflow",
    ownerName: "Fede",
    items: [
      { productId: first.id, quantity: 1, unitPrice: "45035996273704.96" },
      { productId: second.id, quantity: 1, unitPrice: "45035996273704.96" },
    ],
    payments: [{ method: "cash", amount: 1 }],
  }), /subtotal de la venta.*rango seguro/);
  assert.equal(repositories.sales.get("sale-overflow"), null);
  assert.equal(repositories.products.get(first.id).stock, 1);
  assert.equal(repositories.products.get(second.id).stock, 1);
  assert.equal(repositories.stockMovements.list({ productId: first.id }).length, 0);
}));

test("stock control transitions require zero stock and cannot inject a new balance", () => withDatabase((_db, repositories, services) => {
  const product = repositories.products.save(baseProduct({ id: "stock-control", internalCode: "704", name: "TEST Control stock", stock: 2 }));
  assert.throws(() => services.products.saveProduct({ ...product, controlsStock: false }), /Ajustá el stock a cero/);
  assert.equal(repositories.products.get(product.id).controlsStock, true);
  assert.equal(repositories.products.get(product.id).stock, 2);

  services.stock.registerAdjustment({
    id: "stock-control-zero",
    productId: product.id,
    quantity: -2,
    reason: "TEST Cambio de control",
    ownerName: "Fede",
  });
  const withoutControl = services.products.saveProduct({ ...repositories.products.get(product.id), controlsStock: false });
  assert.equal(withoutControl.controlsStock, false);
  assert.equal(withoutControl.stock, null);

  const reenabled = services.products.saveProduct({ ...withoutControl, controlsStock: true, stock: 999, importedStock: 999 });
  assert.equal(reenabled.controlsStock, true);
  assert.equal(reenabled.stock, 0);
  assert.equal(reenabled.importedStock, 0);
  assert.equal(repositories.stockMovements.list({ productId: product.id }).length, 1);
}));

test("repository IPC rejects invalid payloads before reaching SQL", () => withDatabase((db) => {
  const handlers = new Map();
  const fakeIpcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  registerRepositoryIpcHandlers(fakeIpcMain, db);
  assert.ok(handlers.has("repositories:products:save"));
  assert.ok(handlers.has("repositories:suppliers:save"));
  assert.ok(handlers.has("repositories:stockMovements:adjust"));
  assert.throws(
    () => handlers.get("repositories:products:save")({}, null),
    /product must be an object/,
  );
  assert.throws(
    () => handlers.get("repositories:products:get")({}, ""),
    /id must be a non-empty string/,
  );
  assert.throws(
    () => handlers.get("repositories:suppliers:save")({}, null),
    /supplier must be an object/,
  );
  assert.throws(
    () => handlers.get("repositories:stockMovements:adjust")({}, null),
    /adjustment must be an object/,
  );
}));
