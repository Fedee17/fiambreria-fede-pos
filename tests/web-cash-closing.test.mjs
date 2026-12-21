import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrations = new URL("../supabase/migrations/", import.meta.url);
const clerk = "00000000-0000-4000-8000-000000000001";
const manager = "00000000-0000-4000-8000-000000000003";
const cheese = "00000000-0000-4000-8000-000000000031";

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
      ('${cheese}', 'TEST-C-1', 'TEST-Queso', 'unit', 10000, 100000, 80000000, 80000000, 5000, true, false);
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

const rejects = (promise, code) => assert.rejects(promise, (error) => error.code === code);

// Sells `units` cheeses: cash alone, or `cash` cents in cash and the rest with `other`.
async function sell(db, units, { owner = 1, other = null, cash = null } = {}) {
  const subtotal = units * 10000;
  await asUser(db, clerk, "select public.pos_checkout_real_sale($1, $2, $3, $4, $5, $6, null, null, $7::smallint) as value",
    [crypto.randomUUID(), JSON.stringify([{ product_id: cheese, quantity_milli: units * 1000, price_cents: 10000 }]), subtotal,
      "cash", other, other ? cash : null, owner]);
  const history = await asUser(db, clerk, "select public.pos_real_sale_history('') as value");
  return history[0];
}

const status = (db, owner = 1, user = clerk) => asUser(db, user, "select public.pos_cash_status($1::smallint) as value", [owner]);
const move = (db, kind, cents, { owner = 1, note = "", id = crypto.randomUUID() } = {}) =>
  asUser(db, clerk, "select public.pos_add_cash_movement($1, $2::smallint, $3, $4, $5) as value", [id, owner, kind, cents, note]);
const close = (db, { owner = 1, expected, counted, left = 0, bills = null, methods = null, id = crypto.randomUUID(), user = clerk }) =>
  asUser(db, user, "select public.pos_close_cash($1, $2::smallint, $3, $4, $5, $6, $7) as value",
    [id, owner, expected, counted, bills && JSON.stringify(bills), methods && JSON.stringify(methods), left]);
const configure = (db, form, user = manager) => db.transaction(async (tx) => {
  await tx.exec("set local role authenticated");
  await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
  const { revision, ...current } = (await tx.query("select public.pos_cash_status(1::smallint) as value")).rows[0].value.settings;
  delete current.bill_values;
  return (await tx.query("select public.pos_save_cash_settings($1, $2) as value", [revision, JSON.stringify({ ...current, ...form })])).rows[0].value;
});

test("expected cash adds cash sales and income and takes refunds and money out", async (t) => {
  const db = await openDatabase(t);
  const first = (await status(db)).figures;
  assert.equal(first.expected_cash_cents, 0);
  assert.deepEqual((await status(db)).settings.movements, ["withdrawal", "supplier_payment", "expense", "income"]);

  await sell(db, 3);
  const mixed = await sell(db, 2, { other: "transfer", cash: 5000 });
  await asUser(db, clerk, "select public.pos_return_real_sale($1, $2, 1::smallint, 'charge_error', $3, $4) as value",
    [crypto.randomUUID(), mixed.id, JSON.stringify([{ product_id: cheese, line_number: 1, quantity_milli: 2000 }]), mixed.total_cents]);
  await move(db, "income", 100000, { note: "Cambio" });
  await move(db, "withdrawal", 20000);
  await move(db, "supplier_payment", 7000, { note: "TEST-Proveedor" });
  await move(db, "expense", 1500);

  const { figures, movements } = await status(db);
  const cashPaid = figures.methods.find((m) => m.method === "cash");
  const transfer = figures.methods.find((m) => m.method === "transfer");
  assert.equal(figures.sales, 2);
  assert.equal(cashPaid.paid_cents, 30000 + 5000);
  assert.equal(cashPaid.refunded_cents, 5000);
  assert.equal(transfer.refunded_cents, transfer.paid_cents);
  assert.equal(figures.expected_cash_cents, 30000 + 100000 - 20000 - 7000 - 1500);
  assert.equal(movements.length, 4);
});

test("closing keeps what is left as the next fund and later activity goes to the next period", async (t) => {
  const db = await openDatabase(t);
  await sell(db, 5);
  const expected = (await status(db)).figures.expected_cash_cents;
  const id = crypto.randomUUID();
  const closing = await close(db, { id, expected, counted: 49000, left: 10000 });
  assert.equal(closing.difference_cents, -1000);
  assert.equal(closing.left_cents, 10000);
  // The same request answers the same closing; it never closes twice.
  assert.deepEqual(await close(db, { id, expected, counted: 49000, left: 10000 }), closing);
  await rejects(close(db, { id, expected, counted: 50000, left: 10000 }), "23505");

  const next = await status(db);
  assert.equal(next.figures.sales, 0);
  assert.equal(next.figures.expected_cash_cents, 10000);
  assert.equal(next.closings.length, 1);
  await sell(db, 1);
  assert.equal((await status(db)).figures.expected_cash_cents, 20000);
  assert.equal((await status(db)).closings[0].figures.sales, 1);
});

test("a closing that no longer matches the drawer is rejected", async (t) => {
  const db = await openDatabase(t);
  await sell(db, 1);
  const expected = (await status(db)).figures.expected_cash_cents;
  await sell(db, 1);
  await rejects(close(db, { expected, counted: expected }), "P1605");
  await rejects(close(db, { expected: 20000, counted: 5000, left: 6000 }), "22023");
});

test("a shift can start with a counted fund", async (t) => {
  const db = await openDatabase(t);
  await sell(db, 2);
  await close(db, { expected: 20000, counted: 20000, left: 5000 });
  const id = crypto.randomUUID();
  await asUser(db, clerk, "select public.pos_open_cash($1, 1::smallint, 6000) as value", [id]);
  await asUser(db, clerk, "select public.pos_open_cash($1, 1::smallint, 6000) as value", [id]);
  await rejects(asUser(db, clerk, "select public.pos_open_cash($1, 1::smallint, 6000) as value", [crypto.randomUUID()]), "P1601");
  const { period, figures } = await status(db);
  assert.equal(period.carried_cents, 5000);
  assert.equal(figures.opening_cents, 6000);
  assert.equal(figures.expected_cash_cents, 6000);
  const closing = await close(db, { expected: 6000, counted: 6000, left: 6000 });
  assert.equal(closing.figures.opening_cents, 6000);
  assert.equal((await status(db)).period.session_id, null);
});

test("movements can be turned off and voided only while their period is open", async (t) => {
  const db = await openDatabase(t);
  await configure(db, { movements: ["withdrawal"] });
  await rejects(move(db, "expense", 100), "P1602");
  const { id } = await move(db, "withdrawal", 500);
  await asUser(db, clerk, "select public.pos_void_cash_movement($1, 1::smallint) as value", [id]);
  assert.equal((await status(db)).figures.expected_cash_cents, 0);
  assert.equal((await status(db)).movements[0].voided, true);
  const kept = await move(db, "withdrawal", 300);
  await close(db, { expected: -300, counted: 0 });
  await rejects(asUser(db, clerk, "select public.pos_void_cash_movement($1, 1::smallint) as value", [kept.id]), "P1604");
});

test("counting bills and the other methods", async (t) => {
  const db = await openDatabase(t);
  await configure(db, { cash_count: "bills", check_methods: true });
  await sell(db, 3, { other: "debit", cash: 10000 });
  const { figures } = await status(db);
  await rejects(close(db, { expected: 10000, counted: 10000, bills: { 1000: 9 }, methods: { debit: 20000 } }), "22023");
  await rejects(close(db, { expected: 10000, counted: 10000, bills: { 1000: 10 } }), "22023");
  await rejects(close(db, { expected: 10000, counted: 10000, bills: { 300: 1, coins: 9700 }, methods: { debit: 20000 } }), "22023");
  const closing = await close(db, { expected: figures.expected_cash_cents, counted: 10050,
    bills: { 100: 1, coins: 50 }, methods: { debit: 19000 } });
  assert.equal(closing.difference_cents, 50);
  assert.deepEqual(closing.methods, { debit: 19000 });
});

test("each owner can have their own drawer", async (t) => {
  const db = await openDatabase(t);
  await configure(db, { scope: "owner" });
  await sell(db, 1, { owner: 1 });
  await sell(db, 2, { owner: 2 });
  await move(db, "withdrawal", 1000, { owner: 2 });
  assert.equal((await status(db, 1)).figures.expected_cash_cents, 10000);
  assert.equal((await status(db, 2)).figures.expected_cash_cents, 19000);
  await close(db, { owner: 2, expected: 19000, counted: 19000 });
  assert.equal((await status(db, 2)).figures.expected_cash_cents, 0);
  assert.equal((await status(db, 1)).figures.expected_cash_cents, 10000);
  // The way of working changes only with every drawer closed.
  await rejects(configure(db, { scope: "shared" }), "P1607");
  await close(db, { owner: 1, expected: 10000, counted: 10000 });
  await configure(db, { scope: "shared" });
  assert.equal((await status(db, 3)).figures.expected_cash_cents, 0);
  assert.equal((await status(db, 3)).closings.length, 0);
});

test("only managers change the settings and only staff use the drawer", async (t) => {
  const db = await openDatabase(t);
  await rejects(configure(db, { mode: "daily" }, clerk), "42501");
  const saved = await configure(db, { mode: "daily" });
  assert.equal(saved.mode, "daily");
  await rejects(db.transaction(async (tx) => {
    await tx.exec("set local role authenticated");
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [manager]);
    await tx.query("select public.pos_save_cash_settings(1, $1)", [JSON.stringify({ mode: "shift", scope: "shared",
      movements: [], cash_count: "total", check_methods: false })]);
  }), "P1606");
  await rejects(asUser(db, "00000000-0000-4000-8000-000000000099", "select public.pos_cash_status(1::smallint) as value"), "42501");
  await rejects(db.transaction(async (tx) => {
    await tx.exec("set local role anon");
    await tx.query("select public.pos_cash_status(1::smallint)");
  }), "42501");
});
