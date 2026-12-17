import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDatabase, createLiveDatabaseHandle, getDatabase, initializeDatabase } from "../electron/database/database.mjs";
import { createFiscalCheckoutService } from "../electron/fiscal/checkoutService.mjs";
import { registerRepositoryIpcHandlers } from "../electron/ipcHandlers.mjs";

const product = (name) => ({
  id: "TEST-live-product",
  internalCode: "TEST-LIVE",
  barcode: "",
  name,
  category: "Sin clasificar",
  unitType: "unit",
  salePrice: 100,
  importedCost: 60,
  averageCost: 60,
  gainPercent: 25,
  stock: 5,
  controlsStock: true,
  active: true,
});

function fakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle: (channel, handler) => handlers.set(channel, handler),
    invoke: (channel, ...args) => handlers.get(channel)({}, ...args),
  };
}

test("IPC services survive a restore and keep working on the reopened database", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-live-db-"));
  try {
    initializeDatabase({ userDataPath: dir });
    const ipc = fakeIpcMain();
    registerRepositoryIpcHandlers.userDataPath = dir;
    registerRepositoryIpcHandlers(ipc, getDatabase);
    const fiscal = createFiscalCheckoutService(createLiveDatabaseHandle(getDatabase));

    ipc.invoke("repositories:products:save", product("Antes de la copia"));
    const backup = ipc.invoke("backups:create", "manual");
    ipc.invoke("repositories:products:save", product("Después de la copia"));
    const before = getDatabase();

    const restored = ipc.invoke("backups:restore", backup.id);
    assert.equal(restored.restored, true);
    assert.notEqual(getDatabase(), before, "restore reopens SQLite");

    // Same long-lived services, now reading the reopened connection.
    assert.equal(ipc.invoke("repositories:products:get", "TEST-live-product").name, "Antes de la copia");
    assert.ok(Array.isArray(fiscal.list()), "fiscal service follows the reopened connection");
    assert.throws(() => before.prepare("SELECT 1").get(), /not open|closed/i, "the old handle is really closed");
  } finally {
    closeDatabase();
    delete registerRepositoryIpcHandlers.userDataPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
