import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { lineKey, pendingMilli, planReturn, refundedCents, returnState } from "../src/web/returnModel.js";

const migrations = new URL("../supabase/migrations/", import.meta.url);
const clerk = "00000000-0000-4000-8000-000000000001";
const manager = "00000000-0000-4000-8000-000000000003";
const cheese = "00000000-0000-4000-8000-000000000031";
const ham = "00000000-0000-4000-8000-000000000032";
const bread = "00000000-0000-4000-8000-000000000033";
const loose = "00000000-0000-4000-8000-000000000034";

async function openDatabase(t) {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    insert into auth.users values ('${clerk}'), ('${manager}');
  `);
  for (const filename of (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(filename, migrations), "utf8"));
  }
  await db.exec(`
    insert into pos_private.staff (user_id, can_manage) values ('${clerk}', false), ('${manager}', true)
      on conflict (user_id) do nothing;
    insert into public.pos_products (id, code, name, unit_type, price_cents, stock_milli, average_cost_micros,
      last_purchase_cost_micros, gain_basis_points, active, is_test) values
      ('${cheese}', 'TEST-A-1', 'TEST-Queso', 'unit', 10000, 20000, 80000000, 80000000, 5000, true, false),
      ('${ham}', 'TEST-A-2', 'TEST-Jamón', 'kg', 1330000, 10000, 9000000000, null, null, true, false),
      ('${bread}', 'TEST-A-3', 'TEST-Pan sin stock', 'unit', 250000, null, 0, null, null, true, false),
      ('${loose}', 'TEST-A-4', 'TEST-Varios', 'variable', 0, null, 0, null, null, true, false);
  `);
  return db;
}

function asUser(db, user, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.exec("set local role authenticated");
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
    return (await tx.query(sql, params)).rows[0]?.value;
  });
}

const history = async (db, user = clerk) =>
  asUser(db, user, "select public.pos_real_sale_history('') as value");

async function sell(db, items, { first = "cash", second = null, firstBase = null, user = clerk } = {}) {
  const prices = { [cheese]: 10000, [ham]: 1330000, [bread]: 250000 };
  const subtotal = items.reduce((sum, item) =>
    sum + (item.variable_amount_cents ?? Math.floor((item.quantity_milli * prices[item.product_id] + 500) / 1000)), 0);
  await asUser(db, user, "select public.pos_checkout_real_sale($1, $2, $3, $4, $5, $6, null, null, 1::smallint) as value",
    [crypto.randomUUID(), JSON.stringify(items.map((item) => ({ price_cents: prices[item.product_id], ...item }))), subtotal, first, second, firstBase]);
  return (await history(db, user))[0];
}

const giveBack = (db, sale, plan, { user = clerk, id = crypto.randomUUID(), reason = "customer_return", refund = plan.refund_cents } = {}) =>
  asUser(db, user, "select public.pos_return_real_sale($1, $2, 2::smallint, $3, $4, $5) as value",
    [id, sale.id, reason, JSON.stringify(plan.items), refund]);

const everything = (sale) => Object.fromEntries(sale.items.map((item) => [lineKey(item), pendingMilli(item)]));
const product = async (db, id) => (await db.query(`select stock_milli, price_cents, average_cost_micros,
  last_purchase_cost_micros, gain_basis_points, active from public.pos_products where id = $1`, [id])).rows[0];
const item = (sale, id) => sale.items.find((line) => line.product_id === id);

test("Anular una venta entera devuelve el stock y exactamente lo cobrado por cada medio", async (t) => {
  const db = await openDatabase(t);
  // Combined payment above the discount threshold.
  const sale = await sell(db, [{ product_id: ham, quantity_milli: 3337 }, { product_id: cheese, quantity_milli: 2000 },
    { product_id: bread, quantity_milli: 1000 }], { first: "cash", second: "credit", firstBase: 4100033 });
  assert.equal((await product(db, ham)).stock_milli, 6663);
  const plan = planReturn(sale, everything(sale));
  assert.equal(plan.refund_cents, sale.total_cents);
  assert.deepEqual(plan.payments.map((pay) => pay.amount_cents), sale.payments.map((pay) => pay.payable_cents));

  const id = crypto.randomUUID();
  const saved = await giveBack(db, sale, plan, { id, reason: "charge_error" });
  assert.equal(saved.refund_cents, sale.total_cents);
  assert.deepEqual(await giveBack(db, sale, plan, { id, reason: "charge_error" }), saved, "un reintento no repite la anulación");
  await assert.rejects(giveBack(db, sale, plan, { id }), { code: "23505" });
  await assert.rejects(giveBack(db, sale, plan), { code: "P1503" });

  assert.equal((await product(db, ham)).stock_milli, 10000);
  assert.equal((await product(db, cheese)).stock_milli, 20000);
  assert.equal((await product(db, bread)).stock_milli, null);
  const [voided] = await history(db);
  assert.equal(returnState(voided), "void");
  assert.equal(refundedCents(voided), voided.total_cents);
  assert.equal(voided.returns.length, 1);
  assert.equal(voided.returns[0].owner_slot, 2);
  assert.equal(voided.returns[0].reason, "charge_error");

  const detail = await asUser(db, manager, "select public.pos_real_stock_detail($1, 0) as value", [ham]);
  assert.deepEqual(detail.movements.map(({ kind, quantity_milli }) => [kind, quantity_milli]), [["return", 3337], ["sale", -3337]]);
  assert.equal(detail.movements[0].reference, sale.sale_number);
});

test("Las devoluciones por producto suman lo cobrado, sea cual sea el orden", async (t) => {
  const db = await openDatabase(t);
  const sale = await sell(db, [{ product_id: ham, quantity_milli: 3101 }, { product_id: cheese, quantity_milli: 3000 }],
    { first: "transfer", second: "debit", firstBase: 4000001 });
  assert.equal(returnState(sale), null);
  let current = sale;
  for (const [id, quantity] of [[ham, 333], [cheese, 1000], [ham, 1001], [cheese, 2000], [ham, 1767]]) {
    const plan = planReturn(current, { [lineKey(item(current, id))]: quantity });
    assert.ok(plan.payments.every((pay) => pay.amount_cents >= 0));
    await giveBack(db, current, plan);
    [current] = await history(db);
    assert.equal(returnState(current), id === ham && quantity === 1767 ? "void" : "partial");
  }
  assert.equal(refundedCents(current), sale.total_cents);
  assert.deepEqual(current.payments.map((pay) => pay.refunded_cents), sale.payments.map((pay) => pay.payable_cents));
  assert.equal((await product(db, ham)).stock_milli, 10000);
});

test("Una anulación inválida no deja nada a medias", async (t) => {
  const db = await openDatabase(t);
  const sale = await sell(db, [{ product_id: cheese, quantity_milli: 2000 }]);
  const plan = planReturn(sale, everything(sale));
  const withQuantity = (quantity) => ({ ...plan, items: [{ ...plan.items[0], quantity_milli: quantity }] });
  await assert.rejects(giveBack(db, sale, withQuantity(3000)), { code: "P1503" });
  await assert.rejects(giveBack(db, sale, withQuantity(500)), { code: "22023" });
  await assert.rejects(giveBack(db, sale, withQuantity(0)), { code: "22023" });
  await assert.rejects(giveBack(db, sale, plan, { refund: plan.refund_cents - 1 }), { code: "P1503" });
  await assert.rejects(giveBack(db, sale, plan, { reason: "otro" }), { code: "22023" });
  await assert.rejects(giveBack(db, { id: crypto.randomUUID() }, plan), { code: "P1501" });
  await assert.rejects(giveBack(db, sale, { ...plan, items: [plan.items[0], plan.items[0]] }), { code: "P1503" });
  await assert.rejects(giveBack(db, sale, plan, { user: crypto.randomUUID() }), { code: "42501" });
  assert.equal((await db.query("select count(*)::int as n from pos_private.sale_returns")).rows[0].n, 0);
  assert.equal((await product(db, cheese)).stock_milli, 18000);
  await assert.rejects(asUser(db, clerk, "select * from pos_private.sale_returns"), { code: "42501" });
});

test("Dos importes variables de una venta se devuelven por separado y sin mover stock", async (t) => {
  const db = await openDatabase(t);
  const sale = await sell(db, [{ product_id: loose, quantity_milli: 1000, variable_amount_cents: 150000 },
    { product_id: loose, quantity_milli: 1000, variable_amount_cents: 70000 }]);
  const second = sale.items.find((line) => line.line_number === 2);
  const plan = planReturn(sale, { [lineKey(second)]: second.quantity_milli });
  assert.equal(plan.refund_cents, 70000);
  await giveBack(db, sale, plan);
  const [current] = await history(db);
  assert.equal(returnState(current), "partial");
  assert.equal(planReturn(current, everything(current)).refund_cents, 150000);
});

const receiptForm = (overrides = {}, line = {}) => JSON.stringify({
  supplier: "TEST-Proveedor", received_on: "2026-12-01", document_type: "invoice", documents: ["0005-00002528"],
  items: [{ product_id: cheese, quantity_milli: 10000, invoice_cost_micros: 100000000, discount_cents: 0, gain_basis_points: 6000, ...line }],
  ...overrides,
});
const receive = (db, form) => asUser(db, manager, "select public.pos_confirm_real_receipt($1, $2) as value", [crypto.randomUUID(), form]);
const voidReceipt = (db, id, user = manager) => asUser(db, user, "select public.pos_void_real_receipt($1) as value", [id]);

test("Anular una compra devuelve stock, costo, ganancia y precio, y libera el comprobante", async (t) => {
  const db = await openDatabase(t);
  const before = await product(db, cheese);
  const receipt = await receive(db, receiptForm());
  assert.notDeepEqual(await product(db, cheese), before);
  await assert.rejects(voidReceipt(db, receipt.id, clerk), { code: "42501" });
  await assert.rejects(voidReceipt(db, crypto.randomUUID()), { code: "P1501" });

  const voided = await voidReceipt(db, receipt.id);
  assert.ok(voided.voided_at);
  assert.deepEqual(voided.documents, ["0005-00002528"]);
  assert.deepEqual(await product(db, cheese), before);
  await voidReceipt(db, receipt.id);
  assert.deepEqual(await product(db, cheese), before, "anular dos veces no resta dos veces");

  const suppliers = await asUser(db, manager, "select public.pos_real_suppliers('') as value");
  assert.equal(suppliers.length, 0, "un proveedor que solo tuvo una compra anulada no queda en la lista");
  const details = await asUser(db, manager, "select public.pos_real_product_details($1) as value", [cheese]);
  assert.deepEqual(details.receipts, []);
  const detail = await asUser(db, manager, "select public.pos_real_stock_detail($1, 0) as value", [cheese]);
  assert.deepEqual(detail.movements.map(({ kind, quantity_milli, documents }) => [kind, quantity_milli, documents]).sort(),
    [["receipt", 10000, "0005-00002528"], ["receipt_void", -10000, "0005-00002528"]]);

  const again = await receive(db, receiptForm());
  assert.equal(again.voided_at, null);
});

test("Anular una compra respeta los cambios posteriores", async (t) => {
  const db = await openDatabase(t);
  const before = await product(db, cheese);
  const first = await receive(db, receiptForm());
  await db.query("update public.pos_products set price_cents = 90000 where id = $1", [cheese]);
  await sell(db, [{ product_id: bread, quantity_milli: 1000 }]);
  await voidReceipt(db, first.id);
  assert.deepEqual(await product(db, cheese), { ...before, price_cents: 90000 }, "un precio cambiado a mano se conserva");

  await db.query("update public.pos_products set price_cents = 10000 where id = $1", [cheese]);
  const older = await receive(db, receiptForm());
  const newer = await receive(db, receiptForm({ documents: ["0005-00002529"] }, { invoice_cost_micros: 200000000, gain_basis_points: 7000 }));
  const latest = await product(db, cheese);
  await voidReceipt(db, older.id);
  assert.deepEqual(await product(db, cheese), { ...latest, stock_milli: latest.stock_milli - 10000 }, "manda la última compra vigente");
  await voidReceipt(db, newer.id);
  assert.deepEqual(await product(db, cheese), before, "sin compras vigentes vuelve al valor original");
});

test("Un producto nuevo vuelve a quedar sin stock y sin precio", async (t) => {
  const db = await openDatabase(t);
  await db.query("update public.pos_products set price_cents = 0, active = false where id = $1", [bread]);
  const receipt = await receive(db, receiptForm({}, { product_id: bread, initialize_stock: true }));
  await db.query("update public.pos_products set active = true where id = $1", [bread]);
  await voidReceipt(db, receipt.id);
  assert.deepEqual(await product(db, bread), {
    stock_milli: null, price_cents: 0, average_cost_micros: 0, last_purchase_cost_micros: null, gain_basis_points: null, active: false,
  });
});

test("Una compra con el pack y su unidad vuelve a los dos precios anteriores", async (t) => {
  const db = await openDatabase(t);
  await db.query("insert into pos_private.product_pack_links (pack_product_id, unit_product_id, units_per_pack) values ($1, $2, 6)", [cheese, bread]);
  await db.query("update public.pos_products set price_cents = 600000 where id = $1", [cheese]);
  const before = [await product(db, cheese), await product(db, bread)];
  const line = { invoice_cost_micros: 100000000, discount_cents: 0, gain_basis_points: 5000, initialize_stock: true };
  const receipt = await receive(db, receiptForm({ items: [
    { ...line, product_id: bread, quantity_milli: 6000, invoice_cost_micros: 900000000 },
    { ...line, product_id: cheese, quantity_milli: 2000, invoice_cost_micros: 5000000000 },
  ] }));
  await voidReceipt(db, receipt.id);
  assert.deepEqual([await product(db, cheese), await product(db, bread)], before);
});
