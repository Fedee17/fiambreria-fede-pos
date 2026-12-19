import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { closeDatabase, initializeDatabase } from "../electron/database/database.mjs";
import { runMigrations } from "../electron/database/migrations.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { createServices } from "../electron/services/index.mjs";
import {
  costToMicros,
  effectiveUnitCostMicros,
  gainPercentToBasisPoints,
  purchaseSubtotalCents,
  salePriceCentsFromCostAndGain,
} from "../electron/database/valueConverters.mjs";
import { normalizePurchaseDocument } from "../src/data/purchaseDocuments.js";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pos-purchase-sqlite-"));
}

function cleanup(dir) {
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true });
}

function withDatabase(work, options = {}) {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, options.withBackups ? { userDataPath: dir } : {});
    return work({ db, repositories, services, dir });
  } finally {
    closeDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function product(patch = {}) {
  return {
    id: patch.id ?? "prod-unit",
    internalCode: patch.internalCode ?? "100",
    barcode: patch.barcode ?? "",
    name: patch.name ?? "Producto unidad",
    category: "Sin clasificar",
    unitType: patch.unitType ?? "unit",
    salePrice: patch.salePrice ?? 500,
    importedCost: patch.averageCost ?? 100,
    averageCost: patch.averageCost ?? 100,
    lastPurchaseCost: patch.lastPurchaseCost ?? null,
    gainPercent: patch.gainPercent ?? 40,
    stock: patch.stock ?? 0,
    controlsStock: patch.controlsStock ?? true,
    isGeneric: patch.isGeneric ?? false,
    active: patch.active ?? true,
  };
}

function seedBase(repositories, services) {
  const supplier = services.suppliers.saveSupplier({ id: "supplier-1", name: "Mayorista Uno", active: true });
  const unit = repositories.products.save(product());
  const kg = repositories.products.save(product({ id: "prod-kg", internalCode: "101", name: "Queso", unitType: "kg", stock: 1.5, averageCost: 1000, salePrice: 2000 }));
  const noStock = repositories.products.save(product({ id: "prod-var", internalCode: "1", name: "Panadería", unitType: "variable", controlsStock: false, isGeneric: true, stock: 0, averageCost: 0, salePrice: null }));
  return { supplier, unit, kg, noStock };
}

function confirmPayload(patch = {}) {
  return {
    id: patch.id ?? "purchase-1",
    idempotencyKey: patch.idempotencyKey ?? "idem-purchase-1",
    supplierId: patch.supplierId ?? "supplier-1",
    date: patch.date ?? "2026-08-19",
    docType: patch.docType ?? "invoice_a",
    point: patch.point ?? "4",
    number: patch.number ?? "1234",
    ownerName: "Fede",
    items: patch.items ?? [{ id: "line-1", productId: "prod-unit", quantity: 2, cost: 150, discount: 0, gainPercent: 40, note: "ok" }],
    ...patch,
  };
}

test("purchase document normalization keeps fiscal identifiers as text", () => {
  const a = normalizePurchaseDocument(confirmPayload({ point: "4", number: "1234" }));
  const b = normalizePurchaseDocument(confirmPayload({ point: "00004", number: "00001234" }));
  assert.equal(a.pointOfSaleNormalized, "00004");
  assert.equal(a.documentNumberNormalized, "00001234");
  assert.equal(a.documentSnapshot, "Factura A 00004-00001234");
  assert.deepEqual(a, b);
});

test("purchase document normalization rejects invalid types and oversized references", () => {
  assert.throws(() => normalizePurchaseDocument(confirmPayload({ docType: "unknown" })), /tipo de comprobante válido/);
  assert.throws(() => normalizePurchaseDocument(confirmPayload({
    docType: "delivery_note",
    externalReference: "R".repeat(81),
  })), /referencia externa.*80 caracteres/);
  assert.throws(() => normalizePurchaseDocument(confirmPayload({
    docType: "other",
    otherDescription: `Nota ${"X".repeat(76)}`,
  })), /descripción.*80 caracteres/);
});

test("purchase price formation uses effective last invoice cost and half-up cents", () => {
  assert.equal(gainPercentToBasisPoints(12.34), 1234);
  const subtotal = purchaseSubtotalCents(3000, costToMicros(10), 1);
  const effective = effectiveUnitCostMicros(3000, subtotal);
  assert.equal(subtotal, 2999);
  assert.equal(effective, 9_996_667);
  assert.equal(salePriceCentsFromCostAndGain(effective, gainPercentToBasisPoints(12.34)), 1123);
  assert.equal(salePriceCentsFromCostAndGain(costToMicros(1234.56), gainPercentToBasisPoints(40)), 172838);
});

test("purchase confirmation handles unit, kg, several items, stock, snapshots and average costs", () => withDatabase(({ db, repositories, services }) => {
  const { supplier, unit, kg, noStock } = seedBase(repositories, services);
  const result = services.purchases.confirmPurchase(confirmPayload({
    items: [
      { id: "line-unit", productId: unit.id, quantity: 2, cost: 150 },
      { id: "line-kg", productId: kg.id, quantity: 0.5, cost: 1300, discount: 50, gainPercent: 25, note: "promo" },
      { id: "line-var", productId: noStock.id, quantity: 1, cost: 100 },
    ],
  }));

  assert.equal(result.duplicate, false);
  assert.equal(result.purchase.items.length, 3);
  assert.equal(result.purchase.pointOfSaleNormalized, "00004");
  assert.equal(result.purchase.documentNumberNormalized, "00001234");
  assert.equal(repositories.products.get(unit.id).stock, 2);
  assert.equal(repositories.products.get(unit.id).averageCost, 150);
  assert.equal(repositories.products.get(unit.id).lastPurchaseCost, 150);
  assert.equal(repositories.products.get(unit.id).gainPercent, 40);
  assert.equal(repositories.products.get(unit.id).salePrice, 210);
  assert.equal(repositories.products.get(kg.id).stock, 2);
  assert.equal(repositories.products.get(kg.id).averageCost, 1050);
  assert.equal(repositories.products.get(kg.id).lastPurchaseCost, 1200);
  assert.equal(repositories.products.get(kg.id).gainPercent, 25);
  assert.equal(repositories.products.get(kg.id).salePrice, 1500);
  assert.equal(repositories.products.get(noStock.id).stock, null);
  assert.equal(repositories.stockMovements.list().length, 2);
  const movement = repositories.stockMovements.list({ productId: kg.id })[0];
  assert.equal(movement.supplierId, supplier.id);
  assert.equal(movement.supplierNameSnapshot, supplier.name);
  assert.equal(movement.documentSnapshot, "Factura A 00004-00001234");
  const item = repositories.purchases.getComplete("purchase-1").items.find((entry) => entry.id === "line-kg");
  assert.equal(item.stockBefore, 1.5);
  assert.equal(item.stockAfter, 2);
  assert.equal(item.averageCostBefore, 1000);
  assert.equal(item.averageCostAfter, 1050);
  assert.equal(item.effectiveTotal, 600);
  assert.equal(item.effectiveUnitCost, 1200);
  assert.equal(item.gainPercent, 25);
  assert.equal(item.salePriceBefore, 2000);
  assert.equal(item.salePriceAfter, 1500);
  assert.equal(Object.values(db.prepare("PRAGMA integrity_check").get())[0], "ok");
}));

test("purchase confirmation updates sale price from last invoice cost for zero stock and no-stock products", () => withDatabase(({ repositories, services }) => {
  seedBase(repositories, services);
  const zeroStock = repositories.products.save(product({ id: "prod-zero", internalCode: "102", name: "Stock cero", stock: 0, averageCost: 80, salePrice: 100, gainPercent: 50 }));
  const noStock = repositories.products.save(product({ id: "prod-service", internalCode: "103", name: "Sin stock", stock: 0, controlsStock: false, averageCost: 30, salePrice: 40, gainPercent: 10 }));
  const result = services.purchases.confirmPurchase(confirmPayload({
    id: "purchase-price-formation",
    idempotencyKey: "idem-price-formation",
    point: "8",
    number: "77",
    items: [
      { id: "line-zero", productId: zeroStock.id, quantity: 2, cost: 100, discount: 1, gainPercent: 33.33 },
      { id: "line-no-stock", productId: noStock.id, quantity: 1, cost: 123.456789, gainPercent: 12.34 },
    ],
  }));

  assert.equal(result.duplicate, false);
  assert.equal(repositories.products.get(zeroStock.id).averageCost, 99.5);
  assert.equal(repositories.products.get(zeroStock.id).lastPurchaseCost, 99.5);
  assert.equal(repositories.products.get(zeroStock.id).salePrice, 132.66);
  assert.equal(repositories.products.get(zeroStock.id).gainPercent, 33.33);
  assert.equal(repositories.products.get(noStock.id).stock, null);
  assert.equal(repositories.products.get(noStock.id).averageCost, 30);
  assert.equal(repositories.products.get(noStock.id).lastPurchaseCost, 123.46);
  assert.equal(repositories.products.get(noStock.id).salePrice, 138.69);
  assert.equal(repositories.stockMovements.list({ productId: noStock.id }).length, 0);
  const item = repositories.purchases.getComplete("purchase-price-formation").items.find((entry) => entry.id === "line-zero");
  assert.equal(item.salePriceBefore, 100);
  assert.equal(item.salePriceAfter, 132.66);
  assert.equal(item.salePriceAutoUpdated, true);
}));

test("purchase validation rejects invalid supplier, product, quantity, cost and discount without side effects", () => withDatabase(({ repositories, services }) => {
  const { supplier, unit } = seedBase(repositories, services);
  services.suppliers.deactivateSupplier(supplier.id);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload()), /inactivo/);
  services.suppliers.activateSupplier(supplier.id);
  repositories.products.deactivate(unit.id);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload()), /inactivo/);
  repositories.products.save({ ...repositories.products.get(unit.id), active: true });
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: "missing", quantity: 1, cost: 1 }] })), /no existe/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: 0, cost: 1 }] })), /mayor que cero/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: -1, cost: 1 }] })), /mayor que cero/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: "muchas", cost: 1 }] })), /cantidad válida/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: 1, cost: -1 }] })), /negativo/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: 1, cost: "caro" }] })), /costo válido/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: 1, cost: 10, discount: "mucho" }] })), /descuento válido/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: 1, cost: 10, discount: 11 }] })), /descuento/i);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: 1, cost: 10, gainPercent: -1 }] })), /negativa/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: 1, cost: 10, gainPercent: "alta" }] })), /ganancia sobre costo válida/);
  repositories.products.save({ ...repositories.products.get(unit.id), gainPercent: null });
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ items: [{ productId: unit.id, quantity: 1, cost: 10 }] })), /Ganancia sobre costo/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ supplierId: "" })), /proveedor/i);
  assert.equal(repositories.purchases.list().length, 0);
  assert.equal(repositories.stockMovements.list().length, 0);
  assert.equal(repositories.products.get(unit.id).stock, 0);
  assert.equal(repositories.products.get(unit.id).salePrice, 500);
}));

test("purchase validation rejects malformed and impossible document dates without side effects", () => withDatabase(({ repositories, services }) => {
  const { unit } = seedBase(repositories, services);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ date: "19/08/2026" })), /formato AAAA-MM-DD/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ date: "2026-02-30" })), /fecha de comprobante válida/);
  assert.equal(repositories.purchases.list().length, 0);
  assert.equal(repositories.stockMovements.list().length, 0);
  assert.equal(repositories.products.get(unit.id).stock, 0);

  const confirmed = services.purchases.confirmPurchase(confirmPayload({ date: "2028-02-29" }));
  assert.equal(confirmed.purchase.documentDate, "2028-02-29");
}));

test("purchase validation rejects repeated product lines and item ids without changing stock", () => withDatabase(({ repositories, services }) => {
  const { unit, kg } = seedBase(repositories, services);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({
    items: [
      { id: "line-a", productId: unit.id, quantity: 1, cost: 100, gainPercent: 40 },
      { id: "line-b", productId: unit.id, quantity: 2, cost: 120, gainPercent: 40 },
    ],
  })), /Unificá las líneas repetidas/);

  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({
    items: [
      { id: "same-line", productId: unit.id, quantity: 1, cost: 100, gainPercent: 40 },
      { id: "same-line", productId: kg.id, quantity: 0.5, cost: 1200, gainPercent: 25 },
    ],
  })), /ítems repetidos/);

  assert.equal(repositories.purchases.list().length, 0);
  assert.equal(repositories.stockMovements.list().length, 0);
  assert.equal(repositories.products.get(unit.id).stock, 0);
  assert.equal(repositories.products.get(kg.id).stock, 1.5);
}));

test("purchase validation reconciles calculated and declared totals before writing", () => withDatabase(({ repositories, services }) => {
  const { unit } = seedBase(repositories, services);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ total: 299.99 })), /total calculado/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ declaredTotal: "299,99" })), /total declarado/);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ declaredTotal: "-300,00" })), /no puede ser negativo/);
  assert.equal(repositories.purchases.list().length, 0);
  assert.equal(repositories.stockMovements.list().length, 0);
  assert.equal(repositories.products.get(unit.id).stock, 0);

  const confirmed = services.purchases.confirmPurchase(confirmPayload({ total: 300, declaredTotal: "300,00" }));
  assert.equal(confirmed.purchase.total, 300);
  assert.equal(repositories.products.get(unit.id).stock, 2);
  assert.equal(repositories.stockMovements.list({ productId: unit.id }).length, 1);
}));

test("purchase aggregate overflow is rejected without stock, pricing or movements", () => withDatabase(({ repositories, services }) => {
  seedBase(repositories, services);
  const second = repositories.products.save(product({ id: "prod-overflow", internalCode: "104", name: "TEST Compra límite", stock: 0 }));
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({
    id: "purchase-overflow",
    idempotencyKey: "idem-purchase-overflow",
    point: "9",
    number: "99",
    items: [
      { id: "overflow-a", productId: "prod-unit", quantity: 10000, cost: 4510000000, gainPercent: 40 },
      { id: "overflow-b", productId: second.id, quantity: 10000, cost: 4510000000, gainPercent: 40 },
    ],
  })), /total de la compra.*rango seguro/);
  assert.equal(repositories.purchases.get("purchase-overflow"), null);
  assert.equal(repositories.products.get("prod-unit").stock, 0);
  assert.equal(repositories.products.get(second.id).stock, 0);
  assert.equal(repositories.products.get("prod-unit").salePrice, 500);
  assert.equal(repositories.stockMovements.list().length, 0);
}));

test("purchase duplicate prevention works through service, idempotency and SQLite unique indexes", () => withDatabase(({ db, repositories, services }) => {
  seedBase(repositories, services);
  const first = services.purchases.confirmPurchase(confirmPayload());
  const repeat = services.purchases.confirmPurchase(confirmPayload({ id: "purchase-repeat" }));
  assert.equal(repeat.duplicate, true);
  assert.equal(repeat.purchase.id, first.purchase.id);
  assert.equal(repositories.products.get("prod-unit").stock, 2);
  assert.equal(repositories.products.get("prod-unit").salePrice, 210);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ id: "purchase-1", idempotencyKey: "idem-reused-purchase-id", point: "5", number: "4321" })), /ya fue confirmada/);
  assert.equal(repositories.products.get("prod-unit").stock, 2);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ id: "purchase-dup", idempotencyKey: "idem-dup", point: "00004", number: "00001234" })), /Ya existe una compra/);
  assert.throws(() => db.prepare(`
    INSERT INTO purchases (
      id, idempotency_key, supplier, supplier_id, supplier_name_snapshot, document_date,
      document_type, document_type_code, document_type_label, point_of_sale_normalized,
      document_number_normalized, status, total_cents, created_at, confirmed_at, updated_at
    ) VALUES ('raw-dup', 'raw-dup-idem', 'Mayorista Uno', 'supplier-1', 'Mayorista Uno', '2026-08-19',
      'Factura A', 'invoice_a', 'Factura A', '00004', '00001234', 'confirmed', 0,
      '2026-08-19T00:00:00.000Z', '2026-08-19T00:00:00.000Z', '2026-08-19T00:00:00.000Z')
  `).run(), /UNIQUE/);
}));

test("confirmed purchase can be reopened after SQLite restart without duplicating stock or movements", () => {
  const dir = makeTempDir();
  try {
    let db = initializeDatabase({ userDataPath: dir });
    let repositories = createRepositories(db);
    let services = createServices(db, repositories);
    seedBase(repositories, services);
    const first = services.purchases.confirmPurchase(confirmPayload({
      id: "purchase-reopen",
      idempotencyKey: "idem-reopen",
      point: "7",
      number: "99",
    }));
    assert.equal(first.purchase.id, "purchase-reopen");
    assert.equal(repositories.products.get("prod-unit").stock, 2);
    assert.equal(repositories.products.get("prod-unit").lastPurchaseCost, 150);
    assert.equal(repositories.products.get("prod-unit").gainPercent, 40);
    assert.equal(repositories.products.get("prod-unit").salePrice, 210);
    assert.equal(repositories.stockMovements.list({ productId: "prod-unit" }).length, 1);
    closeDatabase();

    db = initializeDatabase({ userDataPath: dir });
    repositories = createRepositories(db);
    services = createServices(db, repositories);
    const listed = repositories.purchases.list({ status: "confirmed" });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, "purchase-reopen");
    const reopened = repositories.purchases.getComplete("purchase-reopen");
    assert.equal(reopened.items.length, 1);
    assert.equal(reopened.status, "confirmed");
    assert.equal(reopened.pointOfSaleNormalized, "00007");
    assert.equal(reopened.documentNumberNormalized, "00000099");
    assert.equal(reopened.items[0].salePriceAfter, 210);

    const repeat = services.purchases.confirmPurchase(confirmPayload({
      id: "purchase-reopen-repeat",
      idempotencyKey: "idem-reopen",
      point: "7",
      number: "99",
    }));
    assert.equal(repeat.duplicate, true);
    assert.equal(repeat.purchase.id, "purchase-reopen");
    assert.equal(repositories.products.get("prod-unit").stock, 2);
    assert.equal(repositories.stockMovements.list({ productId: "prod-unit" }).length, 1);
    assert.equal(Object.values(db.prepare("PRAGMA integrity_check").get())[0], "ok");
  } finally {
    cleanup(dir);
  }
});

test("purchase rollback keeps header, items, stock, movements and backups untouched on failure", () => withDatabase(({ repositories, services }) => {
  const { unit } = seedBase(repositories, services);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ id: "purchase-fail", idempotencyKey: "idem-fail" }), { simulateFailureAfterMovement: true }), /Simulated/);
  assert.equal(repositories.purchases.get("purchase-fail"), null);
  assert.equal(repositories.products.get(unit.id).stock, 0);
  assert.equal(repositories.stockMovements.list().length, 0);
}));

test("purchase confirmation queues automatic backups only after commit", async () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    seedBase(repositories, services);
    assert.equal(services.backups.list({ technical: true }).length, 0);
    services.purchases.confirmPurchase(confirmPayload());
    await services.backups.flushAutomaticBackup();
    assert.ok(services.backups.list({ technical: true }).some((backup) => backup.type === "latest"));
  } finally {
    cleanup(dir);
  }
});

test("other document type requires a stable external duplicate key", () => withDatabase(({ repositories, services }) => {
  seedBase(repositories, services);
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ docType: "other", point: "", number: "", externalReference: "", otherDescription: "" })), /Describí/);
  const result = services.purchases.confirmPurchase(confirmPayload({ id: "purchase-other", idempotencyKey: "idem-other", docType: "other", point: "", number: "", otherDescription: "nota proveedor 44" }));
  assert.equal(result.purchase.externalReference, "NOTA PROVEEDOR 44");
  assert.throws(() => services.purchases.confirmPurchase(confirmPayload({ id: "purchase-other-dup", idempotencyKey: "idem-other-dup", docType: "other", point: "", number: "", otherDescription: "nota   proveedor 44" })), /Ya existe una compra/);
}));

test("operational purchase migration upgrades an existing schema 3 database", () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, "data", "business.sqlite");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE app_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE products (
        id TEXT PRIMARY KEY, internal_code TEXT NOT NULL UNIQUE, barcode TEXT, name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Sin clasificar', unit_type TEXT NOT NULL, sale_price_cents INTEGER,
        imported_cost_micros INTEGER NOT NULL DEFAULT 0, average_cost_micros INTEGER NOT NULL DEFAULT 0,
        stock_quantity_milli INTEGER, imported_stock_quantity_milli INTEGER, stock_min_quantity_milli INTEGER,
        controls_stock INTEGER NOT NULL, is_generic INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
        cost_pending_review INTEGER NOT NULL DEFAULT 0, source_row INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE purchases (
        id TEXT PRIMARY KEY, supplier TEXT NOT NULL, document_type TEXT, point TEXT, number TEXT, reference TEXT,
        owner_id TEXT, owner_name_snapshot TEXT, status TEXT NOT NULL, total_cents INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, confirmed_at TEXT, updated_at TEXT NOT NULL, supplier_id TEXT, supplier_name_snapshot TEXT
      );
      CREATE TABLE purchase_items (
        id TEXT PRIMARY KEY, purchase_id TEXT NOT NULL, product_id TEXT NOT NULL, product_internal_code_snapshot TEXT NOT NULL,
        product_name_snapshot TEXT NOT NULL, unit_type TEXT NOT NULL, quantity_milli INTEGER NOT NULL, unit_cost_micros INTEGER NOT NULL,
        discount_cents INTEGER NOT NULL DEFAULT 0, note TEXT, subtotal_cents INTEGER NOT NULL, stock_movement_id TEXT
      );
      CREATE TABLE stock_movements (
        id TEXT PRIMARY KEY, product_id TEXT NOT NULL, product_internal_code_snapshot TEXT NOT NULL, product_name_snapshot TEXT NOT NULL,
        type TEXT NOT NULL, quantity_milli INTEGER NOT NULL, stock_before_milli INTEGER, stock_after_milli INTEGER,
        reason TEXT, origin TEXT NOT NULL, source_document_id TEXT, owner_id TEXT, owner_name_snapshot TEXT,
        average_cost_micros INTEGER NOT NULL DEFAULT 0, unit_cost_micros INTEGER, created_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, name) VALUES (1, 'create_app_metadata'), (2, 'create_commercial_schema'), (3, 'create_suppliers');
      INSERT INTO app_metadata (key, value) VALUES ('schema_version', '3');
    `);
    runMigrations(db);
    const purchaseColumns = db.prepare("PRAGMA table_info(purchases)").all().map((column) => column.name);
    const productColumns = db.prepare("PRAGMA table_info(products)").all().map((column) => column.name);
    const itemColumns = db.prepare("PRAGMA table_info(purchase_items)").all().map((column) => column.name);
    assert.ok(purchaseColumns.includes("idempotency_key"));
    assert.ok(purchaseColumns.includes("point_of_sale_normalized"));
    assert.ok(productColumns.includes("last_purchase_cost_micros"));
    assert.ok(productColumns.includes("gain_percent_basis_points"));
    assert.ok(itemColumns.includes("effective_unit_cost_micros"));
    assert.ok(itemColumns.includes("sale_price_after_cents"));
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get().count, 6);
    assert.equal(Object.values(db.prepare("PRAGMA integrity_check").get())[0], "ok");
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
