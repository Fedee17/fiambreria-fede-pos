import assert from "node:assert/strict";
import test from "node:test";
import { cashierKeys, restoreCashierStorage } from "../src/web/cashierStorage.js";

const keys = cashierKeys("https://pos.test", "TEST-CUENTA");

function storage(entries = []) {
  const data = new Map(entries);
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
}

test("Caja recupera el ticket y el cobro de la pestaña anterior solo para la cuenta y proyecto activos", () => {
  const otherAccount = cashierKeys("https://pos.test", "TEST-OTRA-CUENTA");
  const otherProject = cashierKeys("https://other.test", "TEST-CUENTA");
  const legacy = storage([
    [keys.sales, "TEST-VENTA"], [keys.checkout, "TEST-COBRO"],
    [otherAccount.sales, "TEST-OTRA-VENTA"], [otherProject.checkout, "TEST-OTRO-COBRO"],
  ]);
  const durable = storage();
  restoreCashierStorage(keys, legacy, durable);
  restoreCashierStorage(keys, storage(), durable);
  assert.equal(durable.getItem(keys.sales), "TEST-VENTA");
  assert.equal(durable.getItem(keys.checkout), "TEST-COBRO");
  assert.equal(legacy.getItem(keys.sales), null);
  assert.equal(legacy.getItem(keys.checkout), null);
  assert.equal(durable.getItem(otherAccount.sales), null);
  assert.equal(durable.getItem(otherProject.checkout), null);
});

test("un fallo al guardar el cobro conserva la copia anterior y no habilita el borrador", () => {
  const legacy = storage([[keys.sales, "TEST-VENTA"], [keys.checkout, "TEST-COBRO"]]);
  const durable = storage();
  assert.throws(() => restoreCashierStorage(keys, legacy, {
    ...durable, setItem() { throw new Error("Disco lleno"); },
  }), /Disco lleno/);
  assert.equal(durable.getItem(keys.sales), null);
  assert.equal(legacy.getItem(keys.checkout), "TEST-COBRO");
  restoreCashierStorage(keys, legacy, durable);
  assert.equal(durable.getItem(keys.checkout), "TEST-COBRO");
});

test("un borrador de una pestaña vieja no reemplaza la copia guardada y un cobro distinto se conserva", () => {
  const legacy = storage([[keys.sales, "TEST-VENTA-VIEJA"], [keys.checkout, "TEST-COBRO-VIEJO"]]);
  const durable = storage([[keys.sales, "TEST-VENTA"], [keys.checkout, "TEST-COBRO"]]);
  assert.throws(() => restoreCashierStorage(keys, legacy, durable), /dos confirmaciones/);
  assert.equal(durable.getItem(keys.checkout), "TEST-COBRO");
  assert.equal(legacy.getItem(keys.checkout), "TEST-COBRO-VIEJO");
  legacy.removeItem(keys.checkout);
  restoreCashierStorage(keys, legacy, durable);
  assert.equal(durable.getItem(keys.sales), "TEST-VENTA");
});
