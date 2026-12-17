import assert from "node:assert/strict";
import fs from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDatabase, initializeDatabase } from "../electron/database/database.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { createServices } from "../electron/services/index.mjs";
import { inventorySeed } from "../src/data/inventorySeed.example.js";
import { createMasterDataSource } from "../src/data/masterDataSource.js";

function withSearch(product) {
  return {
    ...product,
    searchText: `${product.internalCode} ${product.barcode} ${product.name} ${product.category}`.toLowerCase(),
  };
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pos-master-data-"));
}

function cleanup(dir) {
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("master data migration imports products and suppliers once, then creates a verified backup", () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    const payload = {
      products: inventorySeed.map(withSearch),
      suppliers: [{ id: "supplier-a", name: "Proveedor A", cuit: "", active: true }],
      legacyLocalStorage: { "pos-fiambreria.inventory.v1": "[]" },
    };

    const result = services.migration.importMasterData(payload);
    assert.equal(result.products, inventorySeed.length);
    assert.equal(result.suppliers, 1);
    assert.equal(repositories.products.count(), inventorySeed.length);
    assert.equal(repositories.suppliers.count(), 1);
    assert.equal(services.migration.getStatus().status, "completed");
    assert.equal(services.migration.importMasterData(payload).skipped, true);
    assert.equal(repositories.products.count(), inventorySeed.length);

    const backups = services.backups.list();
    assert.ok(backups.some((backup) => backup.type === "Migración inicial"));
    assert.equal(services.backups.verify(backups[0].id).status, "Correcta");
  } finally {
    cleanup(dir);
  }
});

test("master data migration rolls back and stays retryable on duplicate internal codes", () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    assert.throws(() => services.migration.importMasterData({
      products: [
        withSearch({ ...inventorySeed[0], id: "p1", internalCode: "X" }),
        withSearch({ ...inventorySeed[1], id: "p2", internalCode: "X" }),
      ],
      suppliers: [],
      legacyLocalStorage: {},
    }), /duplicado/i);
    assert.equal(repositories.products.count(), 0);
    assert.equal(services.migration.getStatus().status, "pending");

    services.migration.importMasterData({ products: [withSearch({ ...inventorySeed[0], id: "p1", internalCode: "X" })], suppliers: [], legacyLocalStorage: {} });
    assert.equal(repositories.products.count(), 1);
  } finally {
    cleanup(dir);
  }
});

test("browser master data source is available without desktopAPI", async () => {
  const previousWindow = global.window;
  const storage = new Map();
  global.window = {
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  };
  try {
    const source = createMasterDataSource();
    assert.equal(source.kind, "browser");
    const data = await source.bootstrap();
    assert.equal(data.products.length, inventorySeed.length);
  } finally {
    global.window = previousWindow;
  }
});

test("desktop temporary mode skips legacy localStorage migration", async () => {
  const previousWindow = global.window;
  let importCalled = false;
  global.window = {
    desktopAPI: {
      runtime: { isTemporaryTestMode: true },
      migration: {
        getStatus: async () => ({ status: "pending" }),
        importMasterData: async () => {
          importCalled = true;
          throw new Error("No debe importar localStorage en modo temporal.");
        },
      },
      repositories: {
        products: { list: async () => [] },
        suppliers: { list: async () => [] },
        purchases: { list: async () => [] },
        stockMovements: { list: async () => [] },
      },
      system: { getCustomerBackupStatus: async () => ({}) },
    },
  };
  try {
    const source = createMasterDataSource();
    assert.equal(source.kind, "desktop");
    const data = await source.bootstrap();
    assert.deepEqual(data.products, []);
    assert.equal(importCalled, false);
  } finally {
    global.window = previousWindow;
  }
});

test("desktop real mode never imports the bundled development fixture into SQLite", async () => {
  const previousWindow = global.window;
  let importCalled = false;
  global.window = {
    desktopAPI: {
      runtime: { isTemporaryTestMode: false },
      migration: {
        getStatus: async () => ({ status: "pending" }),
        importMasterData: async () => {
          importCalled = true;
          throw new Error("No debe importar fixtures públicos en SQLite real.");
        },
      },
      repositories: {
        products: { list: async () => [] },
        suppliers: { list: async () => [] },
        purchases: { list: async () => [] },
        stockMovements: { list: async () => [] },
      },
      system: { getCustomerBackupStatus: async () => ({}) },
    },
  };
  try {
    const source = createMasterDataSource();
    const data = await source.bootstrap();
    assert.deepEqual(data.products, []);
    assert.equal(importCalled, false);
  } finally {
    global.window = previousWindow;
  }
});

test("preload exposes named APIs without generic SQL or ipcRenderer escape hatch", async () => {
  const preload = await readFile(path.resolve("electron", "preload.cjs"), "utf8");
  assert.equal(preload.includes("executeSql"), false);
  assert.equal(preload.includes("querySql"), false);
  assert.equal(preload.includes("ipcRenderer,"), false);
  assert.ok(preload.includes("migration:getStatus"));
  assert.ok(preload.includes("backups:create"));
});

test("customer backup status contains only safe customer fields", () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    const status = services.system.getCustomerBackupStatus();
    const serialized = JSON.stringify(status);

    assert.deepEqual(Object.keys(status).sort(), [
      "automaticBackupsStatus",
      "backupCount",
      "backupTotalSize",
      "backupTotalSizeLabel",
      "backups",
      "dataStatus",
      "errorCodes",
      "generalStatus",
      "lastBackupAt",
      "lastBackupResult",
      "lastOperations",
      "productCount",
      "restoreAvailable",
      "supplierCount",
    ].sort());
    assert.equal(serialized.includes("Electron"), false);
    assert.equal(serialized.includes("SQLite"), false);
    assert.equal(serialized.includes("schema"), false);
    assert.equal(serialized.includes("master_data_migration"), false);
    assert.equal(serialized.includes("business.sqlite"), false);
    assert.equal(serialized.includes(process.env.USERNAME ?? "__NO_USER__"), false);
    assert.equal(status.dataStatus, "Correcto");
    assert.equal(status.restoreAvailable, true);
  } finally {
    cleanup(dir);
  }
});

test("technical diagnostics require support mode and support mode exposes technical details", () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const normalServices = createServices(db, repositories, { userDataPath: dir, supportMode: false });
    assert.throws(() => normalServices.system.getTechnicalDiagnostics(), /no disponible/i);

    const supportServices = createServices(db, repositories, { userDataPath: dir, supportMode: true });
    const diagnostics = supportServices.system.getTechnicalDiagnostics();
    assert.ok(diagnostics.electron === null || typeof diagnostics.electron === "string");
    assert.ok(diagnostics.node);
    assert.ok(diagnostics.database.path.endsWith("business.sqlite"));
    assert.equal(diagnostics.database.integrity, "ok");
  } finally {
    cleanup(dir);
  }
});

test("exported customer diagnostics are sanitized", () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    const report = services.system.exportCustomerDiagnostics();
    const serialized = JSON.stringify(report);

    assert.equal(serialized.includes("business.sqlite"), false);
    assert.equal(serialized.includes("product_internal"), false);
    assert.equal(serialized.includes("supplier_name"), false);
    assert.equal(serialized.includes("CUIT"), false);
    assert.equal(serialized.includes(process.env.USERNAME ?? "__NO_USER__"), false);
    assert.equal(report.dataStatus, "Correcto");
    assert.equal(typeof report.productCount, "number");
    assert.equal(typeof report.supplierCount, "number");
  } finally {
    cleanup(dir);
  }
});

test("normal navigation names backups and keeps technical support out of the customer view", async () => {
  const app = await readFile(path.resolve("src", "App.jsx"), "utf8");
  const normalViewStart = app.indexOf("function BackupStatusView");
  const technicalStart = app.indexOf("{supportMode &&", normalViewStart);
  const normalView = app.slice(normalViewStart, technicalStart);

  assert.ok(app.includes('label="Copias de seguridad"'));
  assert.equal(app.includes('label="Sistema"'), false);
  assert.equal(normalView.includes("Electron"), false);
  assert.equal(normalView.includes("Node"), false);
  assert.equal(normalView.includes("SQLite"), false);
  assert.equal(normalView.includes("localStorage"), false);
  assert.equal(normalView.includes("Migración"), false);
  assert.ok(normalView.includes("Restaurar una copia"));
  assert.ok(app.includes("Diagnóstico técnico"));
});

test("automatic backups are queued after product and supplier changes and expose safe ids", async () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    services.products.saveProduct(withSearch({ ...inventorySeed[0], id: "auto-product", internalCode: "AUTO-1", name: "Producto auto" }));
    services.suppliers.saveSupplier({ id: "auto-supplier", name: "Proveedor auto", active: true });
    await services.backups.flushAutomaticBackup();

    const status = services.system.getCustomerBackupStatus();
    assert.ok(status.backups.some((backup) => backup.type === "Copia automática reciente"));
    assert.ok(status.backups.some((backup) => backup.type === "Copia diaria"));
    assert.ok(status.backups.some((backup) => backup.type === "Copia semanal"));
    assert.equal(JSON.stringify(status).includes("business.sqlite"), false);
    assert.ok(status.backups.every((backup) => backup.id && !backup.id.includes("..")));
  } finally {
    cleanup(dir);
  }
});

test("manual backups survive automatic retention and daily/weekly keep their limits", () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    services.backups.create("manual");
    for (let index = 0; index < 10; index += 1) services.backups._createBackupRaw({ type: "daily", reason: `daily ${index}` });
    for (let index = 0; index < 6; index += 1) services.backups._createBackupRaw({ type: "weekly", reason: `weekly ${index}` });
    const technical = services.backups.list({ technical: true });
    assert.equal(technical.filter((backup) => backup.type === "manual").length, 1);
    assert.ok(technical.filter((backup) => backup.type === "daily").length <= 7);
    assert.ok(technical.filter((backup) => backup.type === "weekly").length <= 4);
  } finally {
    cleanup(dir);
  }
});

test("restore uses only catalog ids, creates pre-restore and recovers after post-replace failure", () => {
  const dir = makeTempDir();
  try {
    let db = initializeDatabase({ userDataPath: dir });
    let repositories = createRepositories(db);
    let services = createServices(db, repositories, { userDataPath: dir });
    services.products.saveProduct(withSearch({ ...inventorySeed[0], id: "restore-product", internalCode: "REST-1", name: "Antes" }));
    const backup = services.backups.create("manual");
    services.products.saveProduct(withSearch({ ...inventorySeed[0], id: "restore-product", internalCode: "REST-1", name: "Después" }));

    const restored = services.backups.restore(backup.id);
    assert.equal(restored.restored, true);
    db = initializeDatabase({ userDataPath: dir });
    repositories = createRepositories(db);
    assert.equal(repositories.products.get("restore-product").name, "Antes");

    services = createServices(db, repositories, { userDataPath: dir });
    const secondBackup = services.backups.create("manual");
    services.products.saveProduct(withSearch({ ...inventorySeed[0], id: "restore-product", internalCode: "REST-1", name: "Recuperable" }));
    const failed = services.backups.restore(secondBackup.id, { simulateFailureAfterReplace: true });
    assert.equal(failed.recovered, true);
    db = initializeDatabase({ userDataPath: dir });
    repositories = createRepositories(db);
    assert.equal(repositories.products.get("restore-product").name, "Recuperable");
    assert.throws(() => services.backups.restore("../outside"), /inválid|no encontrada/i);
  } finally {
    cleanup(dir);
  }
});

test("restore failure before replacing the database keeps the active database intact", () => {
  const dir = makeTempDir();
  try {
    let db = initializeDatabase({ userDataPath: dir });
    let repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    services.products.saveProduct(withSearch({ ...inventorySeed[0], id: "keep-product", internalCode: "KEEP-1", name: "Copia vieja" }));
    const backup = services.backups.create("manual");
    services.products.saveProduct(withSearch({ ...inventorySeed[0], id: "keep-product", internalCode: "KEEP-1", name: "Dato actual" }));
    services.products.saveProduct(withSearch({ ...inventorySeed[0], id: "keep-product-2", internalCode: "KEEP-2", barcode: "", name: "Solo en la base actual" }));

    const failed = services.backups.restore(backup.id, { simulateFailureBeforeReplace: true });
    assert.equal(failed.restored, false);
    assert.equal(failed.recovered, true);
    assert.match(failed.message, /no se modificaron/);

    db = initializeDatabase({ userDataPath: dir });
    repositories = createRepositories(db);
    assert.equal(repositories.products.get("keep-product").name, "Dato actual");
    assert.equal(repositories.products.get("keep-product-2").name, "Solo en la base actual");
    assert.equal(Object.values(db.prepare("PRAGMA integrity_check").get())[0], "ok");
  } finally {
    cleanup(dir);
  }
});

test("exported customer diagnostics use the commercial placeholder name", () => {
  const dir = makeTempDir();
  try {
    const db = initializeDatabase({ userDataPath: dir });
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, { userDataPath: dir });
    assert.equal(services.system.exportCustomerDiagnostics().app, "Sistema de gestión");
  } finally {
    cleanup(dir);
  }
});
