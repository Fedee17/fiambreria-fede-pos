import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../electron/database/migrations.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { registerRepositoryIpcHandlers } from "../electron/ipcHandlers.mjs";
import { inventorySeed } from "../src/data/inventorySeed.example.js";
import { adjustmentTypes, createMovement, parseQuantityValue, roundStock } from "../src/data/inventoryStore.js";
import { userFacingErrorMessage } from "../src/data/errorMessages.js";

const source = fs.readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");

function fixture(t, { temporary = false, type = "initial", transport, readStock } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  runMigrations(db);
  t.after(() => db.close());
  const repositories = createRepositories(db);
  const product = repositories.products.save({ ...inventorySeed[0], id: "test-ui-stock", stock: 10 });
  const handlers = new Map();
  registerRepositoryIpcHandlers({ handle: (name, handler) => handlers.set(name, handler) }, db, { trustedSender: () => true });
  const calls = [];
  const reads = [], visibleStocks = [];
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
    "\nthis.submit = submitAdjustment;", context,
  );
  return { db, repositories, calls, reads, visibleStocks, invoke, context, submit: () => context.submit({ preventDefault() {} }),
    state: () => ({ stock: products[0].stock, movements, notice, error, saving, formOpen }),
  };
}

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
  assert.match(source, /<button type="submit" disabled=\{adjustmentSaving\}>/);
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
