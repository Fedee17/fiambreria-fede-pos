import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../electron/database/migrations.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { registerRepositoryIpcHandlers } from "../electron/ipcHandlers.mjs";
import { isolatedIpcMain } from "../electron/testing/isolatedProfile.mjs";
import { inventorySeed } from "../src/data/inventorySeed.example.js";
import { adjustmentTypes, createMovement, parseQuantityValue, roundStock } from "../src/data/inventoryStore.js";
import { userFacingErrorMessage } from "../src/data/errorMessages.js";
import { loadPendingStockAdjustment, savePendingStockAdjustment, clearPendingStockAdjustment, PENDING_STOCK_ADJUSTMENT_KEY } from "../src/data/pendingStockAdjustment.js";

const source = fs.readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");

function fixture(t, { temporary = false, type = "initial", transport, readStock, storage, database, dropAdjustmentResponse = false } = {}) {
  const db = database ?? new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  if (!database) { runMigrations(db); t.after(() => db.close()); }
  const repositories = createRepositories(db);
  const product = repositories.products.get("test-ui-stock") ?? repositories.products.save({ ...inventorySeed[0], id: "test-ui-stock", stock: 10 });
  const local = storage ?? memoryStorage();
  const handlers = new Map();
  const ipc = { handle: (name, handler) => handlers.set(name, handler) };
  registerRepositoryIpcHandlers(dropAdjustmentResponse ? isolatedIpcMain(ipc, { dropAdjustmentResponse }) : ipc, db, { trustedSender: () => true });
  const calls = [];
  const reads = [], visibleStocks = [];
  const effects = [];
  const invoke = (payload) => handlers.get("repositories:stock:registerAdjustment")({}, payload);
  let products = [product], movements = [], notice = "", error = "", saving = false, formOpen = true, ids = 0;
  const context = vm.createContext({
    window: { desktopAPI: { repositories: { stock: { registerAdjustment: async (payload) => {
      const cloned = structuredClone(payload);
      calls.push(cloned);
      return transport ? transport(cloned, invoke) : invoke(cloned);
    } }, products: { get: async (id) => {
      reads.push(id);
      const get = () => handlers.get("repositories:products:get")({}, id);
      return readStock ? readStock(id, get) : get();
    } } } } },
    isDesktopRuntime: () => true, isTemporaryTestMode: temporary, temporaryTestMode: temporary,
    stockAdjustmentOperation: { current: null }, adjustmentSubmitting: { current: false },
    stockRecovery: { blocked: false, saving: false, error: "" }, stockRecoveryAttempted: { current: false },
    stockRecoveryBlocked: false,
    masterDataLoading: false, masterDataError: "", useEffect: (effect) => effects.push(effect),
    loadPendingStockAdjustment: () => loadPendingStockAdjustment(local),
    savePendingStockAdjustment: (payload) => savePendingStockAdjustment(structuredClone(payload), local),
    clearPendingStockAdjustment: () => clearPendingStockAdjustment(local),
    setStockRecovery: (value) => { context.stockRecovery = value; },
    selectedProduct: product, owners: ["TEST-OWNER"],
    adjust: { type, qty: "2", reason: "Prueba sintética", owner: "TEST-OWNER" },
    crypto: { randomUUID: () => `TEST-UI-OPERATION-${++ids}` },
    adjustmentTypes, createMovement, roundStock, parseQuantityValue, userFacingErrorMessage,
    setProducts: (fn) => { products = fn(products); visibleStocks.push(products[0].stock); },
    setMovements: (fn) => { movements = fn(movements); },
    setNotice: (value) => { notice = value; },
    setAdjustmentSaving: (value) => { saving = value; },
    setAdjustmentError: (value) => { error = value; },
    setAdjust: (value) => { context.adjust = value; },
    setAdjustOpen: (value) => { formOpen = value; },
  });
  // Exercise the effective form and application handlers with a real, isolated IPC/SQLite boundary.
  vm.runInContext(
    source.slice(source.indexOf("  const onAdjustment ="), source.indexOf("  const onConfirmPurchase =")) +
    source.slice(source.indexOf("  const submitAdjustment ="), source.indexOf("  if (!selectedProduct) return null;")) +
    "\nthis.submit = submitAdjustment; this.recover = recoverStockAdjustment;", context,
  );
  return { db, repositories, calls, reads, visibleStocks, invoke, context, storage: local,
    recover: () => context.recover(), submit: () => context.submit({ preventDefault() {} }),
    startup: async () => { effects.forEach((effect) => effect()); await new Promise((resolve) => setImmediate(resolve)); },
    state: () => ({ stock: products[0].stock, movements, notice, error, saving, formOpen }),
  };
}

function memoryStorage() {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
}

const savedAdjustment = { id: "TEST-RESTART-A", productId: "test-ui-stock", quantity: 2, type: "correction_in", reason: "Prueba de reinicio", ownerName: "TEST-OWNER" };

test("isolated one-shot loss preserves the renderer pending adjustment until normal restart reconciles the same id", async (t) => {
  const first = fixture(t, { dropAdjustmentResponse: true });
  await first.submit();
  assert.equal(first.repositories.products.get("test-ui-stock").stock, 12);
  assert.equal(first.repositories.stockMovements.list().length, 1);
  assert.equal(first.state().stock, 10);
  assert.equal(first.state().movements.length, 0);
  assert.equal(first.state().notice, "");
  assert.equal(first.state().formOpen, true);
  assert.match(first.state().error, /confirmar el ajuste/);
  assert.doesNotMatch(first.state().error, /SQL|sqlite|stack|\/|\\/i);
  const pending = loadPendingStockAdjustment(first.storage).payload;
  assert.deepEqual(pending, first.calls[0]);
  const restarted = fixture(t, { database: first.db, storage: first.storage });
  restarted.context.setMovements(() => restarted.repositories.stockMovements.list());
  await restarted.startup();
  assert.deepEqual(restarted.calls, [pending]);
  assert.equal(restarted.state().stock, 12);
  assert.equal(restarted.state().movements.filter((m) => m.id === pending.id).length, 1);
  assert.equal(restarted.repositories.stockMovements.list().length, 1);
  assert.equal(restarted.state().notice, "Ajuste pendiente recuperado");
  assert.equal(loadPendingStockAdjustment(first.storage).payload, null);
});

test("renderer restart after SQLite commit and lost response recovers same id with later stock 15", async (t) => {
  const first = fixture(t, { transport: (payload, invoke) => {
    assert.deepEqual(loadPendingStockAdjustment(first.storage).payload, payload);
    invoke(payload);
    // Simulate closing the renderer: no response or reconciliation reaches it.
    return new Promise(() => {});
  } });
  void first.submit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(first.repositories.products.get("test-ui-stock").stock, 12);
  assert.equal(first.state().stock, 10);
  const saved = loadPendingStockAdjustment(first.storage).payload;
  assert.equal(first.invoke({ ...saved, id: "TEST-LATER-B", quantity: 3 }).ok, true);
  assert.equal(first.repositories.products.get("test-ui-stock").stock, 15);
  const restarted = fixture(t, { database: first.db, storage: first.storage });
  restarted.context.stockRecovery.blocked = true;
  restarted.context.setMovements(() => restarted.repositories.stockMovements.list());
  await restarted.startup();
  await restarted.startup(); // StrictMode/effect replay must not send another request.
  assert.deepEqual(restarted.calls, [saved]);
  assert.equal(restarted.state().stock, 15);
  assert.deepEqual(restarted.visibleStocks, [15]);
  assert.equal(restarted.repositories.products.get("test-ui-stock").stock, 15);
  assert.equal(restarted.repositories.stockMovements.list().length, 2);
  assert.equal(restarted.state().movements.filter((movement) => movement.id === saved.id).length, 1);
  assert.equal(restarted.state().notice, "Ajuste pendiente recuperado");
  assert.equal(restarted.context.stockRecovery.blocked, false);
  assert.equal(loadPendingStockAdjustment(restarted.storage).payload, null);
});

test("restart between durable save and IPC sends the exact saved payload once", async (t) => {
  const storage = memoryStorage();
  savePendingStockAdjustment(savedAdjustment, storage);
  const restarted = fixture(t, { storage });
  assert.equal(restarted.repositories.stockMovements.list().length, 0);
  await restarted.recover();
  assert.deepEqual(restarted.calls, [savedAdjustment]);
  assert.equal(restarted.state().stock, 12);
  assert.equal(restarted.repositories.stockMovements.list().length, 1);
  assert.equal(restarted.storage.getItem(PENDING_STOCK_ADJUSTMENT_KEY), null);
});

test("recovery blocks new adjustments and repeated recovery while its response is pending", async (t) => {
  const storage = memoryStorage();
  savePendingStockAdjustment(savedAdjustment, storage);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const f = fixture(t, { storage, transport: async (payload, invoke) => { await gate; return invoke(payload); } });
  const pending = f.recover();
  await f.submit();
  await f.recover();
  assert.equal(f.calls.length, 1);
  assert.equal(f.context.stockRecovery.blocked, true);
  assert.equal(f.context.stockRecovery.saving, true);
  assert.equal(f.state().stock, 10);
  release();
  await pending;
  assert.equal(f.state().stock, 12);
  assert.equal(f.context.stockRecovery.blocked, false);
});

test("transient recovery errors retain durable payload and stock until retry reconciles", async (t) => {
  for (const phase of ["write", "read"]) {
    const storage = memoryStorage();
    savePendingStockAdjustment(savedAdjustment, storage);
    let fail = true;
    const f = fixture(t, { storage,
      transport: (payload, invoke) => phase === "write" && fail ? { ok: false, code: "INTERNAL_ERROR" } : invoke(payload),
      readStock: (_id, get) => { if (phase === "read" && fail) throw new Error("SQLITE /private/secret"); return get(); },
    });
    await f.recover();
    assert.equal(f.state().stock, 10);
    assert.equal(f.state().movements.length, 0);
    assert.equal(f.state().notice, "");
    assert.equal(f.context.stockRecovery.blocked, true);
    assert.equal(f.context.stockRecovery.saving, false);
    assert.doesNotMatch(f.context.stockRecovery.error, /SQLITE|private|secret/);
    assert.deepEqual(loadPendingStockAdjustment(storage).payload, savedAdjustment);
    fail = false;
    await f.recover();
    assert.deepEqual(f.calls, [savedAdjustment, savedAdjustment]);
    assert.equal(f.state().stock, 12);
    assert.equal(f.state().movements.length, 1);
    assert.equal(f.repositories.stockMovements.list().length, 1);
    assert.equal(f.state().notice, "Ajuste pendiente recuperado");
    assert.equal(loadPendingStockAdjustment(storage).payload, null);
  }
});

test("invalid or corrupt pending drafts are discarded without IPC or unrelated storage changes", async (t) => {
  const drafts = ["{broken", "null", "[]", JSON.stringify({ version: 2, payload: savedAdjustment }),
    ...[{}, { id: " " }, { productId: "" }, { quantity: 0 }, { quantity: -2 }, { quantity: "2" },
      { quantity: 0.0001 }, { quantity: Number.MAX_SAFE_INTEGER }, { type: "" }, { reason: " " },
      { ownerName: null }, { sql: "SELECT" }].map((patch) => JSON.stringify({ version: 1, payload: Object.keys(patch).length ? { ...savedAdjustment, ...patch } : {} }))];
  for (const raw of drafts) {
    const storage = memoryStorage();
    storage.setItem("other-draft", "keep");
    storage.setItem(PENDING_STOCK_ADJUSTMENT_KEY, raw);
    const f = fixture(t, { storage });
    await f.recover();
    assert.equal(f.calls.length, 0);
    assert.equal(f.reads.length, 0);
    assert.equal(f.repositories.stockMovements.list().length, 0);
    assert.equal(f.state().stock, 10);
    assert.match(f.state().notice, /datos inválidos.*descartado/);
    assert.equal(f.context.stockRecovery.blocked, false);
    assert.equal(storage.getItem(PENDING_STOCK_ADJUSTMENT_KEY), null);
    assert.equal(storage.getItem("other-draft"), "keep");
  }
});

test("invalid 501-character reason leaves no IPC or pending operation and can be corrected", async (t) => {
  const f = fixture(t);
  f.context.adjust = { ...f.context.adjust, reason: "x".repeat(501) };
  await f.submit();
  assert.equal(f.calls.length, 0);
  assert.equal(f.storage.getItem(PENDING_STOCK_ADJUSTMENT_KEY), null);
  assert.equal(f.context.stockAdjustmentOperation.current, null);
  assert.equal(f.state().formOpen, true);
  assert.equal(f.state().saving, false);
  assert.equal(f.repositories.stockMovements.list().length, 0);
  assert.match(f.state().error, /No se envió el ajuste/);
  f.context.adjust = { ...f.context.adjust, reason: "TEST-motivo corregido" };
  await f.submit();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].reason, "TEST-motivo corregido");
  assert.equal(f.state().error, "");
  assert.equal(f.state().stock, 12);
  assert.equal(f.state().formOpen, false);
  assert.equal(f.repositories.stockMovements.list().length, 1);
});

test("storage failure before IPC releases the id and permits a corrected new attempt", async (t) => {
  const storage = memoryStorage();
  const set = storage.setItem;
  let fail = true;
  storage.setItem = (...args) => { if (fail) throw new Error("QuotaExceededError"); return set(...args); };
  const f = fixture(t, { storage });
  const allocated = [];
  const newId = f.context.crypto.randomUUID;
  f.context.crypto.randomUUID = () => { const id = newId(); allocated.push(id); return id; };
  await f.submit();
  assert.equal(f.calls.length, 0);
  assert.equal(f.context.stockAdjustmentOperation.current, null);
  assert.equal(storage.getItem(PENDING_STOCK_ADJUSTMENT_KEY), null);
  assert.equal(f.state().formOpen, true);
  assert.equal(f.state().saving, false);
  assert.equal(f.state().stock, 10);
  assert.match(f.state().error, /No se envió el ajuste/);
  fail = false;
  f.context.adjust = { ...f.context.adjust, reason: "TEST-intento corregido" };
  await f.submit();
  assert.equal(f.calls.length, 1);
  assert.notEqual(f.calls[0].id, allocated[0]);
  assert.equal(f.calls[0].reason, "TEST-intento corregido");
  assert.equal(f.state().error, "");
  assert.equal(f.state().stock, 12);
  assert.equal(f.repositories.stockMovements.list().length, 1);
});

test("recovered committed pending adjustment stays protected if storage fails before retry IPC", async (t) => {
  const storage = memoryStorage();
  savePendingStockAdjustment(savedAdjustment, storage);
  const f = fixture(t, { storage });
  assert.equal(f.invoke(savedAdjustment).ok, true);
  const set = storage.setItem;
  let fail = true;
  storage.setItem = (...args) => { if (fail) throw new Error("QuotaExceededError"); return set(...args); };
  await f.recover();
  assert.equal(f.calls.length, 0);
  assert.equal(f.context.stockAdjustmentOperation.current.id, savedAdjustment.id);
  assert.equal(f.context.stockRecovery.blocked, true);
  assert.deepEqual(loadPendingStockAdjustment(storage).payload, savedAdjustment);
  f.context.adjust = { ...f.context.adjust, qty: "3", reason: "TEST-otro ajuste" };
  await f.submit();
  assert.equal(f.calls.length, 0);
  assert.match(f.state().error, /Recuperá el ajuste pendiente/);
  assert.equal(f.context.stockAdjustmentOperation.current.id, savedAdjustment.id);
  fail = false;
  await f.recover();
  assert.deepEqual(f.calls, [savedAdjustment]);
  assert.equal(f.context.stockRecovery.blocked, false);
  assert.equal(f.state().stock, 12);
  assert.equal(f.repositories.stockMovements.list().length, 1);
  assert.equal(loadPendingStockAdjustment(storage).payload, null);
});

test("temporary mode never accesses pending storage or recovers/sends an adjustment", async (t) => {
  const forbidden = () => { throw new Error("Temporary mode accessed pending storage"); };
  const f = fixture(t, { temporary: true, storage: { getItem: forbidden, setItem: forbidden, removeItem: forbidden } });
  await f.recover();
  await f.startup();
  await f.submit();
  assert.equal(f.calls.length, 0);
  assert.equal(f.reads.length, 0);
  assert.equal(f.state().stock, 12);
  assert.equal(f.repositories.stockMovements.list().length, 0);
});

test("normal adjustment updates visible state and closes only after SQLite confirmation", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const f = fixture(t, { transport: async (payload, invoke) => { await gate; return invoke(payload); } });
  const pending = f.submit();
  assert.equal(f.calls.length, 1);
  assert.equal(f.state().stock, 10);
  assert.equal(f.state().movements.length, 0);
  assert.equal(f.state().notice, "");
  assert.equal(f.state().saving, true);
  assert.equal(f.state().formOpen, true);
  assert.equal(f.repositories.products.get("test-ui-stock").stock, 10);
  release();
  await pending;
  assert.equal(f.state().stock, 12);
  assert.equal(f.state().movements.length, 1);
  assert.equal(f.state().movements[0].stockBefore, 10);
  assert.equal(f.state().movements[0].stockAfter, 12);
  assert.equal(f.state().notice, "Ajuste registrado");
  assert.equal(f.state().saving, false);
  assert.equal(f.state().formOpen, false);
  assert.equal(f.repositories.stockMovements.list().length, 1);
});

test("double submit while pending invokes IPC once and creates one movement", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const f = fixture(t, { transport: async (payload, invoke) => { await gate; return invoke(payload); } });
  const pending = f.submit();
  await f.submit();
  assert.equal(f.calls.length, 1);
  assert.equal(f.state().saving, true);
  assert.match(source, /<button type="submit" disabled=\{adjustmentSaving \|\| stockRecoveryBlocked\}>/);
  release();
  await pending;
  assert.equal(f.repositories.stockMovements.list().length, 1);
  assert.equal(f.state().stock, 12);
});

test("SQLite rejection preserves form and stock and retries the same operation id", async (t) => {
  const f = fixture(t);
  f.db.exec("CREATE TRIGGER fail_ui_adjustment BEFORE INSERT ON stock_movements BEGIN SELECT RAISE(ABORT, 'SQLITE /private/secret stack'); END");
  await f.submit();
  assert.equal(f.state().stock, 10);
  assert.equal(f.state().movements.length, 0);
  assert.equal(f.state().notice, "");
  assert.equal(f.state().formOpen, true);
  assert.equal(f.state().saving, false);
  assert.equal(f.context.adjust.qty, "2");
  assert.match(f.state().error, /No pudimos confirmar el ajuste/);
  assert.doesNotMatch(f.state().error, /SQLITE|private|secret|stack/);
  assert.equal(f.repositories.products.get("test-ui-stock").stock, 10);
  f.db.exec("DROP TRIGGER fail_ui_adjustment");
  await f.submit();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].id, f.calls[1].id);
  assert.equal(f.state().stock, 12);
  assert.equal(f.repositories.stockMovements.list().length, 1);
  assert.equal(f.state().formOpen, false);
});

test("lost confirmation after commit replays the same id without applying stock twice", async (t) => {
  let first = true;
  const f = fixture(t, { transport: (payload, invoke) => {
    const result = invoke(payload);
    if (first) { first = false; throw new Error("Transport failure with private details"); }
    return result;
  } });
  await f.submit();
  assert.equal(f.state().stock, 10);
  assert.equal(f.repositories.products.get("test-ui-stock").stock, 12);
  assert.equal(f.state().formOpen, true);
  assert.doesNotMatch(f.state().error, /private|Transport/);
  const pending = loadPendingStockAdjustment(f.storage).payload;
  const original = { ...f.context.adjust };
  f.context.adjust = { ...original, qty: "3" };
  await f.submit();
  assert.equal(f.calls.length, 1);
  assert.match(f.state().error, /Reintentá el ajuste original/);
  assert.equal(f.context.stockAdjustmentOperation.current.id, pending.id);
  assert.deepEqual(loadPendingStockAdjustment(f.storage).payload, pending);
  assert.equal(f.repositories.stockMovements.list().length, 1);
  f.context.adjust = original;
  await f.submit();
  assert.equal(f.calls[0].id, f.calls[1].id);
  assert.equal(f.state().stock, 12);
  assert.equal(f.state().movements.length, 1);
  assert.equal(f.repositories.stockMovements.list().length, 1);
});

test("retry after stock 10 -> 12 -> 15 reconciles current stock and keeps the original movement once", async (t) => {
  let first = true;
  const f = fixture(t, { transport: (payload, invoke) => {
    const result = invoke(payload);
    if (first) { first = false; throw new Error("Synthetic lost confirmation"); }
    return result;
  } });
  await f.submit();
  const idA = f.calls[0].id;
  assert.equal(f.repositories.products.get("test-ui-stock").stock, 12);
  assert.equal(f.state().stock, 10);
  assert.equal(f.reads.length, 0);
  const later = f.invoke({ ...f.calls[0], id: "TEST-LATER-MOVEMENT", quantity: 3 });
  assert.equal(later.ok, true);
  assert.equal(f.repositories.products.get("test-ui-stock").stock, 15);
  // History may already have been loaded by another successful operation.
  f.context.setMovements(() => f.repositories.stockMovements.list());
  await f.submit();
  assert.equal(f.calls[1].id, idA);
  assert.equal(f.repositories.products.get("test-ui-stock").stock, 15);
  assert.equal(f.state().stock, 15);
  assert.deepEqual(f.visibleStocks, [15]);
  assert.equal(f.state().movements.filter((movement) => movement.id === idA).length, 1);
  assert.equal(f.repositories.stockMovements.list().filter((movement) => movement.id === idA).length, 1);
  assert.equal(f.state().movements.find((movement) => movement.id === idA).stockAfter, 12);
  assert.equal(f.repositories.stockMovements.list().length, 2);
  assert.equal(f.state().notice, "Ajuste registrado");
});

test("success and visible updates wait for the current stock read, blocking double submit", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const f = fixture(t, { readStock: async (_id, get) => { await gate; return get(); } });
  const pending = f.submit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.repositories.products.get("test-ui-stock").stock, 12);
  assert.equal(f.reads.length, 1);
  assert.equal(f.state().stock, 10);
  assert.equal(f.state().notice, "");
  assert.equal(f.state().movements.length, 0);
  assert.equal(f.state().formOpen, true);
  assert.equal(f.state().saving, true);
  await f.submit();
  assert.equal(f.calls.length, 1);
  release();
  await pending;
  assert.equal(f.state().stock, 12);
  assert.equal(f.state().notice, "Ajuste registrado");
  assert.equal(f.state().formOpen, false);
});

test("post-commit read failures retain id and form without stale stock or normal success", async (t) => {
  for (const failedRead of [() => { throw new Error("SQLITE /private/secret stack"); }, () => null,
    () => ({ id: "test-ui-stock", stock: NaN }), () => ({ id: "test-other", stock: 12 })]) {
    let fail = true;
    const f = fixture(t, { readStock: (_id, get) => fail ? failedRead() : get() });
    await f.submit();
    assert.equal(f.repositories.products.get("test-ui-stock").stock, 12);
    assert.equal(f.state().stock, 10);
    assert.equal(f.state().movements.length, 0);
    assert.equal(f.state().notice, "");
    assert.equal(f.state().formOpen, true);
    assert.equal(f.state().saving, false);
    assert.equal(f.state().error, "El ajuste fue guardado, pero no se pudo actualizar el stock en pantalla. Recargá los datos.");
    const id = f.calls[0].id;
    assert.equal(f.context.stockAdjustmentOperation.current.id, id);
    fail = false;
    await f.submit();
    assert.equal(f.calls[1].id, id);
    assert.equal(f.state().stock, 12);
    assert.equal(f.state().movements.length, 1);
    assert.equal(f.repositories.stockMovements.list().length, 1);
    assert.equal(f.state().error, "");
    assert.equal(f.state().notice, "Ajuste registrado");
    assert.equal(f.context.stockAdjustmentOperation.current, null);
  }
});

test("uncertain adjustment cannot be replaced with changed data before recovery", async (t) => {
  const f = fixture(t, { transport: () => { throw new Error("Timeout"); } });
  await f.submit();
  f.context.adjust = { ...f.context.adjust, qty: "3" };
  await f.submit();
  assert.equal(f.calls.length, 1);
  assert.match(f.state().error, /ajuste original/);
  assert.equal(f.state().stock, 10);
});

test("incoming and outgoing forms send positive quantities and use SQLite stock snapshots", async (t) => {
  for (const type of ["correction_in", "correction_out"]) {
    const f = fixture(t, { type });
    // Model another persisted change before this adjustment: UI must use the returned stock, not stale 10.
    f.repositories.products.setStockAndCost("test-ui-stock", 20000, 0);
    await f.submit();
    assert.equal(f.calls[0].quantity, 2);
    assert.equal(f.calls[0].type, type);
    assert.equal(f.state().movements[0].stockBefore, 20);
    assert.equal(f.state().stock, type === "correction_out" ? 18 : 22);
    assert.equal(f.state().stock, f.repositories.products.get("test-ui-stock").stock);
  }
});

test("temporary adjustment retains its local incoming and outgoing behavior without IPC", async (t) => {
  for (const type of ["correction_in", "correction_out"]) {
    const f = fixture(t, { temporary: true, type });
    await f.submit();
    assert.equal(f.calls.length, 0);
    assert.equal(f.reads.length, 0);
    assert.equal(f.state().stock, type === "correction_out" ? 8 : 12);
    assert.equal(f.state().movements.length, 1);
    assert.equal(f.state().notice, "Ajuste registrado");
    assert.equal(f.state().formOpen, false);
    assert.equal(f.repositories.products.get("test-ui-stock").stock, 10);
    assert.equal(f.repositories.stockMovements.list().length, 0);
  }
});
