import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  addDays, axisTicks, businessToday, change, chartPoints, compactMoney, marginOf, percent, periodRange, weekMap,
} from "../src/web/dashboardModel.js";

const migrations = new URL("../supabase/migrations/", import.meta.url);
const clerk = "00000000-0000-4000-8000-000000000001";
const manager = "00000000-0000-4000-8000-000000000003";
const ids = Object.fromEntries(["cheese", "ham", "bread", "idle"].map((name, index) => [name, `00000000-0000-4000-8000-00000000004${index}`]));
const today = businessToday();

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
    insert into pos_private.staff (user_id, can_manage) values ('${clerk}', false), ('${manager}', true) on conflict (user_id) do nothing;
    insert into public.pos_products (id, code, name, unit_type, category, price_cents, stock_milli, average_cost_micros,
      last_purchase_cost_micros, gain_basis_points, active, is_test) values
      ('${ids.cheese}', 'TEST-T-1', 'TEST-Queso', 'unit', 'TEST-Quesos', 1000000, 12000, 6000000000, 6000000000, 5000, true, false),
      ('${ids.ham}', 'TEST-T-2', 'TEST-Jamón', 'kg', 'TEST-Fiambres', 2000000, 500000, 0, 25000000000, null, true, false),
      ('${ids.bread}', 'TEST-T-3', 'TEST-Pan', 'unit', 'TEST-Almacén', 100000, null, 0, null, null, true, false),
      ('${ids.idle}', 'TEST-T-4', 'TEST-Parado', 'unit', 'TEST-Almacén', 100000, 4000, 500000000, 500000000, null, true, false);
  `);
  return db;
}

async function call(db, user, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.exec("set local role authenticated");
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
    return (await tx.query(sql, params)).rows[0]?.value;
  });
}

// Sells and moves the sale to the given day, at 12:00 in Buenos Aires.
async function sellOn(db, date, items, { method = "debit", owner = 1, hour = 12 } = {}) {
  const prices = { [ids.cheese]: 1000000, [ids.ham]: 2000000, [ids.bread]: 100000 };
  const rows = items.map(([id, quantity]) => ({ product_id: id, quantity_milli: quantity, price_cents: prices[id] }));
  const subtotal = rows.reduce((sum, row) => sum + row.quantity_milli * row.price_cents / 1000, 0);
  const sale = await call(db, clerk, "select public.pos_checkout_real_sale($1, $2, $3, $4, null, null, null, null, $5::smallint) as value",
    [crypto.randomUUID(), JSON.stringify(rows), subtotal, method, owner]);
  await db.query("update pos_private.sales set created_at = ($2::date + make_interval(hours => $3)) at time zone 'America/Argentina/Buenos_Aires' where id = $1",
    [sale.id, date, hour]);
  return sale.id;
}
const dashboard = (db, { from, to, compareFrom }, user = manager) =>
  call(db, user, "select public.pos_real_dashboard($1, $2, $3) as value", [from, to, compareFrom]);

test("El tablero suma lo cobrado, la ganancia con costo y lo compara con el período anterior", async (t) => {
  const db = await openDatabase(t);
  const day = addDays(today, -1);
  const range = periodRange("custom", today, { from: addDays(day, -6), to: day });
  await sellOn(db, day, [[ids.cheese, 2000], [ids.bread, 1000]]);
  await sellOn(db, day, [[ids.ham, 1500]], { method: "credit", owner: 2, hour: 18 });
  await sellOn(db, addDays(day, -7), [[ids.cheese, 1000]]);

  const data = await dashboard(db, range);
  // $20.000 + $1.000 by debit, $30.000 plus 10 % by credit.
  assert.deepEqual(data.current, { sales: 2, revenue_cents: 5400000, profit_cents: 800000, costed_cents: 2000000 });
  assert.deepEqual(data.previous, { sales: 1, revenue_cents: 1000000, profit_cents: 400000, costed_cents: 1000000 });
  assert.deepEqual(data.series, [
    { bucket: 6, current: false, sales: 1, revenue_cents: 1000000 }, { bucket: 6, current: true, sales: 2, revenue_cents: 5400000 }]);
  assert.deepEqual(data.payments, [
    { method: "credit", revenue_cents: 3300000, previous_cents: 0 }, { method: "debit", revenue_cents: 2100000, previous_cents: 1000000 }]);
  assert.deepEqual(data.owners.map(({ owner_slot, sales }) => [owner_slot, sales]), [[2, 1], [1, 1]]);
  assert.deepEqual(data.products.map(({ name, revenue_cents, profit_cents }) => [name, revenue_cents, profit_cents]),
    [["TEST-Jamón", 3300000, null], ["TEST-Queso", 2000000, 800000], ["TEST-Pan", 100000, null]]);
  assert.equal(data.categories.reduce((sum, category) => sum + category.revenue_cents, 0), 5400000);
  assert.deepEqual(data.hours.map(({ hour }) => hour).sort(), [12, 18]);

  await assert.rejects(dashboard(db, range, clerk), { code: "42501" });
  await assert.rejects(dashboard(db, { ...range, to: addDays(range.from, 400) }), { code: "22023" });
  await assert.rejects(dashboard(db, { ...range, compareFrom: range.from }), { code: "22023" });
});

test("Lo anulado deja de sumar y figura aparte", async (t) => {
  const db = await openDatabase(t);
  const range = periodRange("week", today);
  const voided = await sellOn(db, addDays(today, -2), [[ids.cheese, 1000]]);
  const partial = await sellOn(db, addDays(today, -2), [[ids.cheese, 3000]]);
  const giveBack = (id, quantity, refund) => call(db, clerk, "select public.pos_return_real_sale($1, $2, 1::smallint, 'customer_return', $3, $4) as value",
    [crypto.randomUUID(), id, JSON.stringify([{ product_id: ids.cheese, line_number: 1, quantity_milli: quantity }]), refund]);
  await giveBack(voided, 1000, 1000000);
  await giveBack(partial, 1000, 1000000);

  const data = await dashboard(db, range);
  assert.deepEqual(data.current, { sales: 1, revenue_cents: 2000000, profit_cents: 800000, costed_cents: 2000000 });
  assert.deepEqual(data.payments, [{ method: "debit", revenue_cents: 2000000, previous_cents: 0 }]);
  assert.deepEqual(data.returns, { count: 2, refund_cents: 2000000 });
});

test("Las decisiones salen del stock, los costos y lo que se vende", async (t) => {
  const db = await openDatabase(t);
  const range = periodRange("week", today);
  const empty = await dashboard(db, range);
  assert.equal(empty.idle, null, "sin un mes de ventas no se puede saber qué está parado");
  assert.deepEqual(empty.current, { sales: 0, revenue_cents: 0, profit_cents: null, costed_cents: 0 });
  assert.deepEqual(empty.below_cost.products.map(({ name }) => name), ["TEST-Jamón"]);

  await sellOn(db, addDays(today, -40), [[ids.bread, 1000]]);
  await sellOn(db, addDays(today, -3), [[ids.cheese, 10000]]);
  const data = await dashboard(db, range);
  // 10 units in 28 days and 2 left: 5 days.
  assert.deepEqual(data.running_out.products.map(({ name, days_left }) => [name, days_left]), [["TEST-Queso", 5]]);
  assert.deepEqual(data.idle.products.map(({ name, value_cents }) => [name, value_cents]), [["TEST-Parado", 200000]]);
  assert.equal(data.stock_value_cents, 1400000);
});

test("Las compras anuladas no suman en Compras por proveedor", async (t) => {
  const db = await openDatabase(t);
  const receive = (document, cost) => call(db, manager, "select public.pos_confirm_real_receipt($1, $2) as value", [crypto.randomUUID(), JSON.stringify({
    supplier: "TEST-Proveedor", received_on: addDays(today, -1), document_type: "invoice", documents: [document],
    items: [{ product_id: ids.cheese, quantity_milli: 1000, invoice_cost_micros: cost, gain_basis_points: 5000 }] })]);
  await receive("0001-00000001", 7000000000);
  const wrong = await receive("0001-00000002", 9000000000);
  await call(db, manager, "select public.pos_void_real_receipt($1) as value", [wrong.id]);
  const { suppliers } = await dashboard(db, periodRange("week", today));
  assert.deepEqual(suppliers, [{ name: "TEST-Proveedor", amount_cents: 700000, receipts: 1, previous_cents: 0 }]);
});

test("Cada período se compara con uno del mismo largo", () => {
  assert.deepEqual(periodRange("today", "2026-12-18"), { from: "2026-12-18", to: "2026-12-18", compareFrom: "2026-12-11",
    comparison: "el mismo día de la semana anterior" });
  assert.equal(periodRange("week", "2026-12-18").compareFrom, "2026-12-05");
  assert.equal(periodRange("month", "2026-01-18").compareFrom, "2025-12-01");
  assert.equal(periodRange("custom", "2026-12-18", { from: "2026-12-10", to: "2026-12-12" }).compareFrom, "2026-12-07");
  assert.equal(periodRange("custom", "2026-12-18", { from: "2026-12-12", to: "2026-12-10" }), null);
  assert.equal(periodRange("custom", "2026-12-18", { from: "", to: "2026-12-10" }), null);
});

test("El gráfico no dibuja lo que todavía no pasó y agrupa los rangos largos", () => {
  const until = "2026-12-18T18:30:00Z"; // 15:30 in Buenos Aires
  const day = chartPoints({ hourly: true, until, series: [{ bucket: 15, current: true, sales: 2, revenue_cents: 500 }] }, periodRange("today", "2026-12-18"));
  assert.equal(day.find((point) => point.label === "15 h").current, 500);
  assert.equal(day.find((point) => point.label === "16 h").current, null);
  assert.equal(day.find((point) => point.label === "16 h").previous, null);

  const month = periodRange("custom", "2026-12-18", { from: "2026-12-15", to: "2026-12-21" });
  const points = chartPoints({ hourly: false, until, series: [{ bucket: 3, current: true, sales: 1, revenue_cents: 100 }] }, month);
  assert.deepEqual(points.map((point) => point.current), [0, 0, 0, 100, null, null, null]);
  assert.equal(points[3].title, "Viernes 18/12");

  const year = chartPoints({ hourly: false, until, series: [{ bucket: 0, current: true, sales: 1, revenue_cents: 100 }, { bucket: 6, current: true, sales: 1, revenue_cents: 50 }] },
    { from: "2026-01-01", to: "2026-12-18", compareFrom: "2025-01-13" });
  assert.equal(year.length, 51);
  assert.equal(year[0].current, 150);
});

test("El mapa promedia por la cantidad de veces que hubo cada día", () => {
  // 8 days: two Fridays and one of each other day.
  const map = weekMap({ until: "2026-12-19T02:59:00Z", hours: [
    { weekday: 5, hour: 18, sales: 4, revenue_cents: 1000 }, { weekday: 6, hour: 11, sales: 1, revenue_cents: 800 }] },
  { from: "2026-12-11", to: "2026-12-18" });
  assert.equal(map.bestDay.name, "Sábado");
  assert.equal(map.quietDay.name, "Viernes");
  assert.equal(map.peak.hour, 11);
  assert.equal(weekMap({ until: "2026-12-19T02:59:00Z", hours: [{ weekday: 5, hour: 18, sales: 1, revenue_cents: 1 }] }, { from: "2026-12-15", to: "2026-12-18" }), null);
});

test("Las cifras se leen cortas y los ejes son redondos", () => {
  assert.equal(change(150, 100), 0.5);
  assert.equal(change(150, 0), null);
  assert.equal(marginOf({ profit_cents: null, costed_cents: 0 }), null);
  assert.equal(compactMoney(123456700), "$1,2 M");
  assert.equal(compactMoney(4500000), "$45 mil");
  assert.equal(percent(-0.084), "8,4 %");
  assert.deepEqual(axisTicks(870000), [0, 500000, 1000000]);
  assert.deepEqual(axisTicks(0), [0]);
});
