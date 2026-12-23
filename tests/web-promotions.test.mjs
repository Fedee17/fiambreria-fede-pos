import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { planReturn } from "../src/web/returnModel.js";

const migrations = new URL("../supabase/migrations/", import.meta.url);
const clerk = "00000000-0000-4000-8000-000000000001";
const manager = "00000000-0000-4000-8000-000000000003";
const cheese = "00000000-0000-4000-8000-000000000031";
const ham = "00000000-0000-4000-8000-000000000032";
const bread = "00000000-0000-4000-8000-000000000033";
const prices = { [cheese]: 10000, [ham]: 1330000, [bread]: 250000 };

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
    insert into public.pos_products (id, code, name, category, unit_type, price_cents, stock_milli, average_cost_micros,
      last_purchase_cost_micros, gain_basis_points, active, is_test) values
      ('${cheese}', 'TEST-C-1', 'TEST-Queso', 'Quesos', 'unit', 10000, 100000, 80000000, 80000000, 5000, true, false),
      ('${ham}', 'TEST-J-1', 'TEST-Jamón', 'Fiambres', 'kg', 1330000, 100000, 0, 800000000, 6000, true, false),
      ('${bread}', 'TEST-P-1', 'TEST-Pan', 'Panadería', 'unit', 250000, null, 0, null, null, true, false);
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

const save = (db, form, { id = crypto.randomUUID(), revision = null, user = manager } = {}) =>
  asUser(db, user, "select public.pos_save_promotion($1, $2, $3) as value", [id, revision, JSON.stringify({
    name: "TEST-Promo", kind: "percent", percent_bp: 1000, product_ids: [], categories: [], ...form })]);

const gross = (item) => Math.floor((item.quantity_milli * prices[item.product_id] + 500) / 1000);

// Sells the lines as Caja would send them; `discount_cents` and `promotion_id` only where Caja found a promotion.
async function sell(db, items, { soldAt = null, id = crypto.randomUUID() } = {}) {
  const lines = items.map((item) => ({ price_cents: prices[item.product_id], ...item }));
  const subtotal = lines.reduce((sum, item) => sum + gross(item) - (item.discount_cents ?? 0), 0);
  await asUser(db, clerk, "select public.pos_checkout_real_sale($1, $2, $3, 'cash', null, null, null, null, 1::smallint, $4) as value",
    [id, JSON.stringify(lines), subtotal, soldAt]);
  return (await asUser(db, clerk, "select public.pos_real_sale_history('') as value"))[0];
}

test("each kind of promotion takes the right amount off a line", async (t) => {
  const db = await openDatabase(t);
  const tenOff = await save(db, { name: "TEST-Quesos 10 %", categories: ["Quesos"] });
  const threeForTwo = await save(db, { name: "TEST-3x2 pan", kind: "bundle", percent_bp: 10000, group_size: 3, product_ids: [bread] });
  const bulk = await save(db, { name: "TEST-Jamón por cantidad", kind: "quantity_price", min_quantity_milli: 500,
    special_price_cents: 1200000, product_ids: [ham] });
  assert.equal(tenOff.kind, "percent");

  // 3 cheeses at $100: 10 % is $30. 7 breads: two groups of three, $5.000 off. 0,750 kg of ham at $12.000 instead of $13.300.
  const sale = await sell(db, [
    { product_id: cheese, quantity_milli: 3000, discount_cents: 3000, promotion_id: tenOff.id },
    { product_id: bread, quantity_milli: 7000, discount_cents: 500000, promotion_id: threeForTwo.id },
    { product_id: ham, quantity_milli: 750, discount_cents: 97500, promotion_id: bulk.id },
  ]);
  const byProduct = Object.fromEntries(sale.items.map((item) => [item.product_id, item]));
  assert.deepEqual([byProduct[cheese].discount_cents, byProduct[cheese].subtotal_cents, byProduct[cheese].promotion_name],
    [3000, 27000, "TEST-Quesos 10 %"]);
  assert.deepEqual([byProduct[bread].discount_cents, byProduct[bread].subtotal_cents], [500000, 1250000]);
  assert.deepEqual([byProduct[ham].discount_cents, byProduct[ham].subtotal_cents], [97500, 900000]);
  assert.equal(sale.subtotal_cents, 27000 + 1250000 + 900000);
  assert.equal(sale.total_cents, sale.subtotal_cents);
});

test("limits: below the quantity, incomplete groups and the best of two promotions", async (t) => {
  const db = await openDatabase(t);
  await save(db, { name: "TEST-2da al 50", kind: "bundle", percent_bp: 5000, group_size: 2, product_ids: [bread] });
  await save(db, { name: "TEST-Jamón por cantidad", kind: "quantity_price", min_quantity_milli: 500,
    special_price_cents: 1200000, product_ids: [ham] });
  const best = await save(db, { name: "TEST-Fiambres 20 %", percent_bp: 2000, categories: ["Fiambres"] });

  // One bread alone and 0,499 kg of ham take nothing from the per-quantity promotion; the 20 % still applies to the ham.
  await rejects(sell(db, [{ product_id: bread, quantity_milli: 1000, discount_cents: 125000, promotion_id: best.id }]), "P1001");
  const single = await sell(db, [{ product_id: bread, quantity_milli: 1000 }]);
  assert.equal(single.items[0].discount_cents, 0);
  assert.equal(single.items[0].promotion_name, null);

  // 0,499 kg × $13.300 = $6.636,70; 20 % = $1.327,34. At 0,5 kg the special price saves $650 and 20 % saves $1.330: 20 % wins.
  const light = await sell(db, [{ product_id: ham, quantity_milli: 499, discount_cents: 132734, promotion_id: best.id }]);
  assert.deepEqual([light.items[0].subtotal_cents, light.items[0].promotion_name], [663670 - 132734, "TEST-Fiambres 20 %"]);
  await rejects(sell(db, [{ product_id: ham, quantity_milli: 500, discount_cents: 65000, promotion_id: best.id }]), "P1001");
  const heavy = await sell(db, [{ product_id: ham, quantity_milli: 500, discount_cents: 133000, promotion_id: best.id }]);
  assert.equal(heavy.items[0].discount_cents, 133000);
});

test("a promotion only applies on its dates and days, and while active", async (t) => {
  const db = await openDatabase(t);
  const today = (await db.query("select (now() at time zone 'America/Argentina/Buenos_Aires')::date::text as d, extract(isodow from (now() at time zone 'America/Argentina/Buenos_Aires'))::int as w")).rows[0];
  const other = today.w === 7 ? 1 : today.w + 1;
  await save(db, { name: "TEST-Otro día", categories: ["Quesos"], weekdays: [other] });
  await save(db, { name: "TEST-Vencida", categories: ["Quesos"], starts_on: "2020-01-01", ends_on: "2020-01-31" });
  const paused = await save(db, { name: "TEST-Pausada", categories: ["Quesos"], active: false });
  const plain = await sell(db, [{ product_id: cheese, quantity_milli: 1000 }]);
  assert.equal(plain.items[0].discount_cents, 0);

  const resumed = await save(db, { name: "TEST-Pausada", categories: ["Quesos"], active: true, starts_on: today.d, ends_on: today.d, weekdays: [today.w] },
    { id: paused.id, revision: paused.revision });
  await rejects(sell(db, [{ product_id: cheese, quantity_milli: 1000 }]), "P1001");
  const offered = await sell(db, [{ product_id: cheese, quantity_milli: 1000, discount_cents: 1000, promotion_id: resumed.id }]);
  assert.equal(offered.items[0].subtotal_cents, 9000);
  const cashier = await asUser(db, clerk, "select public.pos_cashier_promotions() as value");
  assert.deepEqual(cashier.map((promotion) => promotion.name), ["TEST-Otro día", "TEST-Pausada"]);
  assert.deepEqual(cashier[1].product_ids, [cheese]);
});

test("a sale with no promotion is stored exactly as before", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  const items = [{ product_id: cheese, quantity_milli: 2000, price_cents: 10000 }];
  const sale = await sell(db, items, { id });
  assert.deepEqual([sale.subtotal_cents, sale.items[0].discount_cents, sale.items[0].promotion_name], [20000, 0, null]);
  const stored = (await db.query("select request_body from pos_private.sales where request_id = $1", [id])).rows[0].request_body;
  assert.deepEqual(stored[0], items);
  // Sent again it is the same sale.
  await sell(db, items, { id });
  assert.equal((await db.query("select count(*)::int as n from pos_private.sales")).rows[0].n, 1);
});

test("a sale charged without connection keeps the discount given, within the line", async (t) => {
  const db = await openDatabase(t);
  const gone = await save(db, { name: "TEST-Terminada", categories: ["Quesos"], active: false });
  const soldAt = new Date(Date.now() - 60000).toISOString();
  const sale = await sell(db, [{ product_id: cheese, quantity_milli: 1000, discount_cents: 1000, promotion_id: gone.id }], { soldAt });
  assert.deepEqual([sale.items[0].subtotal_cents, sale.items[0].promotion_name], [9000, "TEST-Terminada"]);
  await rejects(sell(db, [{ product_id: cheese, quantity_milli: 1000, discount_cents: 10000, promotion_id: gone.id }], { soldAt }), "22023");
  await rejects(sell(db, [{ product_id: cheese, quantity_milli: 1000, discount_cents: 500 }], { soldAt }), "22023");
});

test("returning part of a promoted line gives back its share of what was paid", async (t) => {
  const db = await openDatabase(t);
  const deal = await save(db, { name: "TEST-3x2 pan", kind: "bundle", percent_bp: 10000, group_size: 3, product_ids: [bread] });
  const sale = await sell(db, [{ product_id: bread, quantity_milli: 3000, discount_cents: 250000, promotion_id: deal.id }]);
  assert.equal(sale.total_cents, 500000);
  const line = { product_id: bread, line_number: 1 };
  const key = `${bread}:1`;

  const first = planReturn(sale, { [key]: 1000 });
  assert.equal(first.refund_cents, 166667);
  await asUser(db, clerk, "select public.pos_return_real_sale($1, $2, 1::smallint, 'customer_return', $3, $4) as value",
    [crypto.randomUUID(), sale.id, JSON.stringify([{ ...line, quantity_milli: 1000 }]), first.refund_cents]);
  const after = (await asUser(db, clerk, "select public.pos_real_sale_history('') as value"))[0];
  const totals = async () => (await asUser(db, manager, "select public.pos_promotions() as value"))
    .map((promotion) => [promotion.sold_lines, promotion.discount_cents]);
  // The promotion list counts only what was kept: 2 of 3 breads keep 2/3 of the discount.
  assert.deepEqual(await totals(), [[1, 166667]]);
  const rest = planReturn(after, { [key]: 2000 });
  assert.equal(rest.refund_cents, 500000 - 166667);
  await asUser(db, clerk, "select public.pos_return_real_sale($1, $2, 1::smallint, 'customer_return', $3, $4) as value",
    [crypto.randomUUID(), sale.id, JSON.stringify([{ ...line, quantity_milli: 2000 }]), rest.refund_cents]);
  assert.deepEqual(await totals(), [[0, 0]]);
});

test("only managers edit promotions, and an edit needs the current revision", async (t) => {
  const db = await openDatabase(t);
  await rejects(save(db, { categories: ["Quesos"] }, { user: clerk }), "42501");
  await rejects(save(db, {}), "22023");
  await rejects(save(db, { kind: "bundle", percent_bp: 10000, group_size: 1, product_ids: [bread] }), "22023");
  await rejects(save(db, { categories: ["Quesos"], starts_on: "2027-02-01", ends_on: "2027-01-01" }), "22023");
  const id = crypto.randomUUID();
  const created = await save(db, { categories: ["Quesos"] }, { id });
  assert.equal((await save(db, { categories: ["Quesos"] }, { id })).revision, 1);
  await rejects(save(db, { name: "TEST-Otra", categories: ["Quesos"] }, { id }), "23505");
  const edited = await save(db, { percent_bp: 1500, categories: ["Quesos"] }, { id, revision: created.revision });
  assert.equal(edited.revision, 2);
  await rejects(save(db, { categories: ["Quesos"] }, { id, revision: created.revision }), "P1701");
  const list = await asUser(db, manager, "select public.pos_promotions() as value");
  assert.deepEqual(list.map((promotion) => [promotion.percent_bp, promotion.sold_lines]), [[1500, 0]]);
  await rejects(asUser(db, clerk, "select public.pos_promotions() as value"), "42501");
});
