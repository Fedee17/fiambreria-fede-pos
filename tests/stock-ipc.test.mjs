import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../electron/database/migrations.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { registerRepositoryIpcHandlers } from "../electron/ipcHandlers.mjs";
import { createStockService } from "../electron/services/stockService.mjs";
import { stockAdjustmentDirections } from "../electron/services/stockAdjustmentTypes.mjs";
import { inventorySeed } from "../src/data/inventorySeed.example.js";
import { adjustmentTypes } from "../src/data/inventoryStore.js";

const channel = "repositories:stock:registerAdjustment";
const request = (patch = {}) => ({ id: "TEST-ADJUSTMENT-001", productId: "test-stock-product", quantity: 2, reason: "Prueba sintética", ownerName: "TEST-OWNER", ...patch });

function fixture(t, file = ":memory:", seed = true) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys=ON");
  runMigrations(db);
  let closed = false;
  const close = () => { if (!closed) { db.close(); closed = true; } };
  t.after(close);
  const repositories = createRepositories(db);
  if (seed) repositories.products.save({ ...inventorySeed[0], id: "test-stock-product", stock: 10 });
  const handlers = new Map();
  const sender = {}, frame = {};
  const event = { sender, senderFrame: frame };
  const trustedSender = (event) => event?.sender === sender && event?.senderFrame === frame;
  registerRepositoryIpcHandlers({ handle: (name, handler) => handlers.set(name, handler) }, db, { trustedSender });
  let transactions = 0;
  const exec = db.exec.bind(db);
  db.exec = (sql) => { if (sql === "BEGIN IMMEDIATE") transactions++; return exec(sql); };
  const invoke = (...args) => handlers.get(channel)(event, ...args);
  const stock = () => repositories.products.get("test-stock-product").stock;
  const movements = () => repositories.stockMovements.list();
  return { db, close, repositories, handlers, event, invoke, stock, movements, transactions: () => transactions };
}

function stockWriteSnapshot(f) {
  return {
    product: f.repositories.products.getRow("test-stock-product"),
    movements: f.movements(),
    owners: f.repositories.owners.list({ includeInactive: true }),
    changes: f.db.prepare("SELECT total_changes() AS count").get().count,
  };
}

function assertStockIntegrity(f) {
  assert.equal(f.db.isTransaction, false);
  assert.equal(Object.values(f.db.prepare("PRAGMA integrity_check").get())[0], "ok");
  assert.deepEqual(f.db.prepare("PRAGMA foreign_key_check").all(), []);
}

for (const boundary of ["service", "IPC"]) {
  const call = (f, payload) => {
    if (boundary === "IPC") return f.invoke(payload);
    try {
      return { ok: true, value: createStockService(f.db, f.repositories).registerAdjustment(payload) };
    } catch (error) {
      return { ok: false, code: error.code, error: error.message };
    }
  };

  test(`stock ${boundary} rejects new adjustments for products without stock control before any write`, (t) => {
    const f = fixture(t);
    f.repositories.products.save({ ...f.repositories.products.get("test-stock-product"), controlsStock: false });
    const before = stockWriteSnapshot(f);
    const result = call(f, request());
    assert.deepEqual(result, {
      ok: false,
      code: "STOCK_NOT_CONTROLLED",
      error: "Este producto no controla stock. No se puede registrar el ajuste.",
    });
    assert.deepEqual(stockWriteSnapshot(f), before);
    assert.equal(f.movements().length, 0);
    assert.equal(f.repositories.owners.list().length, 0);
    assert.doesNotMatch(JSON.stringify(result), /SQLITE|stack|business\.sqlite|Error invoking remote method|[\\/]/);
    assertStockIntegrity(f);
  });

  test(`stock ${boundary} replays confirmed history after stock control is disabled but rejects a new id`, (t) => {
    const f = fixture(t);
    const payload = request({ type: "initial" });
    const first = call(f, payload);
    assert.equal(first.ok, true);
    assert.equal(f.stock(), 12);
    assert.equal(first.value.stockBefore, 10);
    assert.equal(first.value.stockAfter, 12);
    f.repositories.products.save({ ...f.repositories.products.get("test-stock-product"), controlsStock: false });
    const before = stockWriteSnapshot(f);
    assert.deepEqual(call(f, payload), first);
    assert.equal(f.stock(), null);
    assert.equal(f.movements().length, 1);
    assert.deepEqual(stockWriteSnapshot(f), before);
    assert.equal(call(f, { ...payload, id: "TEST-DISABLED-NEW" }).code, "STOCK_NOT_CONTROLLED");
    assert.equal(call(f, { ...payload, quantity: 3 }).code, "VALIDATION_ERROR");
    assert.deepEqual(stockWriteSnapshot(f), before);
    assertStockIntegrity(f);
  });

  test(`stock ${boundary} rejects unknown adjustment types without any writes`, (t) => {
    const f = fixture(t);
    const before = stockWriteSnapshot(f);
    for (const type of ["correction_oot", "unknown", "INITIAL", "constructor", "__proto__", "toString", "SQLITE secret /private/business.sqlite stack"]) {
      const result = call(f, request({ type }));
      assert.deepEqual(result, {
        ok: false, code: "INVALID_ADJUSTMENT_TYPE",
        error: "El tipo de ajuste no es válido. Seleccioná una opción disponible.",
      });
      assert.deepEqual(stockWriteSnapshot(f), before);
      assert.equal(f.transactions(), 0);
      assertStockIntegrity(f);
    }
  });

  test(`stock ${boundary} preserves explicit directions and idempotency for every admitted type`, (t) => {
    const f = fixture(t);
    const expectedTypes = [
      ["initial", "in"], ["correction_in", "in"], ["correction_out", "out"],
      ["waste", "out"], ["own_use", "out"], ["breakage", "out"], ["shortage", "out"],
      ["customer_return", "in"], ["supplier_return", "out"], ["Ajuste manual", "in"],
    ];
    assert.deepEqual(adjustmentTypes.map(({ key, direction }) => [key, direction]), expectedTypes.slice(0, -1));
    assert.deepEqual(Object.entries(stockAdjustmentDirections), expectedTypes);
    let stock = 10;
    for (const [type, direction] of expectedTypes) {
      const payload = request({ id: `TEST-ALL-TYPES-${type}`, type });
      const result = call(f, payload);
      assert.equal(result.ok, true);
      assert.equal(result.value.stockBefore, stock);
      stock += direction === "in" ? 2 : -2;
      assert.equal(result.value.stockAfter, stock);
      assert.equal(result.value.quantity, direction === "in" ? 2 : -2);
      assert.equal(result.value.type, type);
      assert.equal(f.stock(), stock);
      const beforeReplay = stockWriteSnapshot(f);
      assert.deepEqual(call(f, payload), result);
      assert.deepEqual(stockWriteSnapshot(f), beforeReplay);
      assertStockIntegrity(f);
    }
    assert.equal(f.movements().length, expectedTypes.length);
  });

  test(`stock ${boundary} accepts unit integers and weight quantities of up to three decimals`, (t) => {
    const f = fixture(t);
    for (const [unitType, quantities] of [["unit", [1, 2]], ["kg", [0.001, 0.5, 1.125]]]) {
      f.repositories.products.save({ ...f.repositories.products.get("test-stock-product"), unitType, stock: 10 });
      let stockMilli = 10000;
      for (const quantity of quantities) {
        const payload = request({ id: `TEST-QTY-${unitType}-${quantity}`, quantity, type: "correction_in" });
        const result = call(f, payload);
        assert.equal(result.ok, true);
        assert.equal(result.value.stockBefore, stockMilli / 1000);
        stockMilli += Math.round(quantity * 1000);
        assert.equal(result.value.stockAfter, stockMilli / 1000);
        assert.equal(result.value.quantity, quantity);
        assert.equal(f.stock(), stockMilli / 1000);
        const beforeReplay = stockWriteSnapshot(f);
        assert.deepEqual(call(f, payload), result);
        assert.deepEqual(stockWriteSnapshot(f), beforeReplay);
        assertStockIntegrity(f);
      }
    }
    assert.equal(f.movements().length, 5);
  });

  test(`stock ${boundary} rejects invalid quantities without partial stock, owner or movement writes`, (t) => {
    const f = fixture(t);
    for (const unitType of ["unit", "kg"]) {
      f.repositories.products.save({ ...f.repositories.products.get("test-stock-product"), unitType });
      const before = stockWriteSnapshot(f);
      const invalid = [1.0001, 0.0009, 0, -1, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER];
      if (unitType === "unit") invalid.push(0.5, 1.001);
      for (const quantity of invalid) {
        const result = call(f, request({ quantity }));
        const structuralRejection = !Number.isFinite(quantity) || quantity <= 0 || quantity === Number.MAX_SAFE_INTEGER;
        assert.equal(result.ok, false);
        assert.equal(result.code, boundary === "IPC" && structuralRejection ? "VALIDATION_ERROR" : "INVALID_ADJUSTMENT_QUANTITY");
        if (result.code === "INVALID_ADJUSTMENT_QUANTITY") {
          assert.equal(result.error, "La cantidad debe ser positiva: entera para productos por unidad o con hasta tres decimales para productos por peso.");
        }
        assert.doesNotMatch(result.error, /SQLITE|stack|adjustment\.quantity|Error invoking remote method/);
        assert.deepEqual(stockWriteSnapshot(f), before);
        assertStockIntegrity(f);
      }
    }
  });

  test(`stock ${boundary} replays fractional history after changing the product to unit`, (t) => {
    const f = fixture(t);
    f.repositories.products.save({ ...f.repositories.products.get("test-stock-product"), unitType: "kg" });
    const payload = request({ quantity: 0.5, type: "correction_in" });
    const first = call(f, payload);
    assert.equal(first.ok, true);
    f.repositories.products.save({ ...f.repositories.products.get("test-stock-product"), unitType: "unit" });
    const before = stockWriteSnapshot(f);
    assert.deepEqual(call(f, payload), first);
    assert.equal(call(f, { ...payload, id: "TEST-NEW-FRACTIONAL" }).code, "INVALID_ADJUSTMENT_QUANTITY");
    assert.deepEqual(stockWriteSnapshot(f), before);
    assert.equal(f.stock(), 10.5);
    assert.equal(f.movements().length, 1);
    assertStockIntegrity(f);
  });
}

test("stock IPC confirms one service transaction and returns the persisted movement", (t) => {
  const f = fixture(t);
  const result = f.invoke(request());
  assert.equal(result.ok, true);
  assert.equal(f.transactions(), 1);
  assert.equal(f.stock(), 12);
  assert.equal(f.movements().length, 1);
  assert.deepEqual(result.value, f.repositories.stockMovements.get(request().id));
  assert.equal(result.value.quantity, 2);
  assert.equal(result.value.stockBefore, 10);
  assert.equal(result.value.stockAfter, 12);
  assert.equal(result.value.origin, "adjustment");
  assert.equal(result.value.owner, "TEST-OWNER");
  assert.equal(Object.values(f.db.prepare("PRAGMA integrity_check").get())[0], "ok");
  assert.equal(f.db.prepare("PRAGMA foreign_key_check").all().length, 0);
});

test("stock adjustment types apply incoming and outgoing directions with positive requests and safe replay", (t) => {
  const f = fixture(t);
  let expectedStock = 10;
  for (const type of adjustmentTypes) {
    const payload = request({ id: `TEST-DIRECTION-${type.key}`, type: type.key });
    const before = expectedStock;
    expectedStock += type.direction === "out" ? -2 : 2;
    const result = f.invoke(payload);
    assert.equal(result.ok, true);
    assert.equal(result.value.stockBefore, before);
    assert.equal(result.value.stockAfter, expectedStock);
    assert.equal(result.value.quantity, type.direction === "out" ? -2 : 2);
    assert.deepEqual(f.invoke(payload), result);
    assert.equal(f.stock(), expectedStock);
  }
  assert.equal(f.movements().length, adjustmentTypes.length);
  assert.equal(f.invoke(request({ id: "TEST-NEGATIVE", quantity: -2, type: "correction_out" })).code, "VALIDATION_ERROR");
});

test("stock IPC validates the complete request before calling the service or writing", (t) => {
  const f = fixture(t);
  for (const payload of [null, [], new Date(), {}, request({ id: " " }), request({ productId: "" }),
    request({ id: 1 }), request({ quantity: 0 }), request({ quantity: -1 }), request({ quantity: NaN }),
    request({ quantity: Infinity }), request({ quantity: "2" }), request({ quantity: 0.0001 }),
    request({ quantity: Number.MAX_SAFE_INTEGER }), request({ quantity: {} }), request({ reason: " " }),
    request({ reason: "x".repeat(501) }), request({ ownerName: [] }), request({ type: null }),
    request({ type: "" }), request({ sql: "UPDATE products" }), Object.create(request())]) {
    const result = f.invoke(payload);
    assert.equal(result.ok, false);
    assert.equal(result.code, "VALIDATION_ERROR");
  }
  assert.equal(f.transactions(), 0);
  assert.equal(f.stock(), 10);
  assert.equal(f.movements().length, 0);
  assert.equal(f.repositories.owners.list().length, 0);
});

test("stock IPC rejects extra arguments, other senders and subframes before the service", (t) => {
  const f = fixture(t);
  const handler = f.handlers.get(channel);
  for (const result of [f.invoke(), f.invoke(request(), "extra"), handler({}, request()),
    handler({ ...f.event, sender: {} }, request()), handler({ ...f.event, senderFrame: {} }, request())]) {
    assert.equal(result.code, "VALIDATION_ERROR");
  }
  const handlers = new Map();
  registerRepositoryIpcHandlers({ handle: (name, handler) => handlers.set(name, handler) }, f.db);
  assert.equal(handlers.get(channel)(f.event, request()).code, "VALIDATION_ERROR");
  assert.equal(f.transactions(), 0);
  assert.equal(f.stock(), 10);
});

test("stock IPC reports a missing product as a business error without writes", (t) => {
  const f = fixture(t);
  const result = f.invoke(request({ productId: "test-missing-product" }));
  assert.equal(result.ok, false);
  assert.equal(result.code, "PRODUCT_NOT_FOUND");
  assert.match(result.error, /producto.*seleccionarlo/i);
  assert.equal(f.stock(), 10);
  assert.equal(f.movements().length, 0);
  assert.equal(f.repositories.owners.list().length, 0);
});

test("stock IPC rolls back internal failures and never exposes SQL, paths or stacks", (t) => {
  const f = fixture(t);
  f.db.exec("CREATE TRIGGER fail_adjustment BEFORE INSERT ON stock_movements BEGIN SELECT RAISE(ABORT, 'SQLITE secret /private/business.sqlite SELECT stack trace'); END");
  const result = f.invoke(request());
  assert.equal(result.ok, false);
  assert.equal(result.code, "INTERNAL_ERROR");
  assert.match(result.error, /stock no se modificó/);
  assert.doesNotMatch(JSON.stringify(result), /SQLITE|secret|private|SELECT|stack|trace/);
  assert.equal(f.stock(), 10);
  assert.equal(f.movements().length, 0);
  assert.equal(f.repositories.owners.list().length, 0);
  f.db.exec("DROP TRIGGER fail_adjustment");
  assert.equal(f.invoke(request()).ok, true);
  assert.equal(f.stock(), 12);
  assert.equal(f.movements().length, 1);
});

test("stock IPC replays the same persistent id across connections without duplicate writes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-stock-ipc-"));
  const f = fixture(t, path.join(dir, "test.sqlite"));
  f.db.exec("CREATE TABLE test_stock_writes(n INTEGER); INSERT INTO test_stock_writes VALUES(0); CREATE TRIGGER count_stock_writes AFTER UPDATE OF stock_quantity_milli ON products BEGIN UPDATE test_stock_writes SET n=n+1; END");
  const first = f.invoke(request());
  assert.equal(first.ok, true);
  assert.deepEqual(f.invoke(request()), first);
  f.close();
  // Reopening SQLite with a new service instance must recover the same stored result.
  const reopened = fixture(t, path.join(dir, "test.sqlite"), false);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(reopened.invoke(request()), first);
  for (const patch of [{ quantity: 3 }, { reason: "Otro motivo" }, { productId: "test-other-product" },
    { ownerName: "TEST-OTHER-OWNER" }, { type: "correction_in" }]) {
    assert.equal(reopened.invoke(request(patch)).code, "VALIDATION_ERROR");
  }
  assert.equal(reopened.stock(), 12);
  assert.equal(reopened.movements().length, 1);
  assert.equal(reopened.db.prepare("SELECT n FROM test_stock_writes").get().n, 1);
});

test("stock IPC cannot reuse a movement id from another origin", (t) => {
  const f = fixture(t);
  f.repositories.stockMovements.insert({ id: request().id, productId: "test-stock-product", productCode: "TEST-UNIT-001",
    productName: "TEST-Producto", type: "Ajuste manual", quantity: 2, stockBefore: 10, stockAfter: 12, reason: "Prueba sintética", origin: "manual" });
  assert.equal(f.invoke(request()).code, "VALIDATION_ERROR");
  assert.equal(f.stock(), 10);
  assert.equal(f.movements().length, 1);
});

test("preload exposes only registerAdjustment for stock and sanitizes transport failures", async () => {
  let api;
  const calls = [];
  let fail = false;
  const response = { ok: true, value: { id: "TEST-ADJUSTMENT-001" } };
  vm.runInNewContext(fs.readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
      ipcRenderer: { sendSync: () => false, invoke: async (...args) => {
        calls.push(args);
        if (fail) throw new Error("Error invoking remote method SQLITE /private/secret stack trace");
        return response;
      } },
    }),
  });
  assert.deepEqual(Object.keys(api.repositories.stock), ["registerAdjustment"]);
  assert.equal(api.ipcRenderer, undefined);
  assert.equal(api.repositories.stock.invoke, undefined);
  const payload = request();
  assert.equal(await api.repositories.stock.registerAdjustment(payload), response);
  assert.deepEqual(calls, [[channel, payload]]);
  fail = true;
  const rejected = await api.repositories.stock.registerAdjustment(payload);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "INTERNAL_ERROR");
  assert.doesNotMatch(JSON.stringify(rejected), /SQLITE|private|secret|stack|trace/);
});
