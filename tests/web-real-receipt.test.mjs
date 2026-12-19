import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { isNewSupplier, productsToActivate, supplierKey } from "../src/web/receiptModel.js";

const migrations = new URL("../supabase/migrations/", import.meta.url);
const clerk = "00000000-0000-4000-8000-000000000001";
const manager = "00000000-0000-4000-8000-000000000003";
const cheese = "00000000-0000-4000-8000-000000000031";
const ham = "00000000-0000-4000-8000-000000000032";
const costsMigration = "20261218120000_pos_real_receipt_costs.sql";

async function openDatabase(t, beforeMigration) {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    insert into auth.users values ('${clerk}'), ('${manager}');
  `);
  for (const filename of (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort()) {
    await beforeMigration?.(db, filename);
    await db.exec(await readFile(new URL(filename, migrations), "utf8"));
  }
  await db.exec(`
    insert into pos_private.staff (user_id, can_manage) values ('${clerk}', false), ('${manager}', true)
      on conflict (user_id) do nothing;
    insert into public.pos_products (id, code, name, unit_type, price_cents, stock_milli, average_cost_micros,
      last_purchase_cost_micros, gain_basis_points, is_test) values
      ('${cheese}', 'TEST-RCP-1', 'TEST-Queso de recepción', 'unit', 10000, 2000, 80000000, 80000000, 5000, false),
      ('${ham}', 'TEST-RCP-2', 'TEST-Jamón de recepción', 'kg', 900000, null, 0, null, null, false);
  `);
  return db;
}

function asUser(db, user, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.exec("set local role authenticated");
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
    return tx.query(sql, params);
  });
}

const receive = (db, id, form, user = manager) =>
  asUser(db, user, "select public.pos_confirm_real_receipt($1, $2) as receipt", [id, JSON.stringify(form)])
    .then(({ rows: [{ receipt }] }) => receipt);

const baseForm = (overrides = {}) => ({
  supplier: "Distribuidora Sur", received_on: "2026-12-01", document_type: "invoice", documents: ["0005-00002528"],
  declared_total_cents: 95000, initialize_stock: false,
  items: [{ product_id: cheese, quantity_milli: 10000, invoice_cost_micros: 100000000, discount_cents: 5000, gain_basis_points: null }],
  ...overrides,
});

const product = async (db, id) => (await db.query(
  "select stock_milli, average_cost_micros, last_purchase_cost_micros, gain_basis_points, price_cents from public.pos_products where id = $1",
  [id])).rows[0];

test("Recepción actualiza stock, último costo efectivo, costo promedio y precio de venta", async (t) => {
  const db = await openDatabase(t);
  const receipt = await receive(db, "00000000-0000-4000-8000-000000000101", baseForm());

  // 10 units x $100 - $50 discount = $950; effective cost $95; $95 x 1,50 = $142,50 -> $200.
  assert.deepEqual(await product(db, cheese), {
    stock_milli: 12000, average_cost_micros: 92500000, last_purchase_cost_micros: 95000000,
    gain_basis_points: 5000, price_cents: 20000,
  });
  const [line] = receipt.items;
  assert.equal(line.subtotal_cents, 95000);
  assert.equal(line.effective_cost_micros, 95000000);
  assert.equal(line.price_before_cents, 10000);
  assert.equal(line.price_after_cents, 20000);
  assert.equal(receipt.document_type, "invoice");
  assert.equal(line.average_before_micros, 80000000);
  assert.equal(line.average_after_micros, 92500000);

  // Retrying the same request does not receive the goods twice.
  await receive(db, "00000000-0000-4000-8000-000000000101", baseForm());
  assert.equal((await product(db, cheese)).stock_milli, 12000);
});

test("Recepción rechaza el mismo comprobante aunque el proveedor se escriba distinto", async (t) => {
  const db = await openDatabase(t);
  await receive(db, "00000000-0000-4000-8000-000000000102", baseForm());
  for (const supplier of ["DISTRIBUIDORA SUR S.A.", "Distribuidora  Súr SA", "distribuidora sur s.r.l."]) {
    await assert.rejects(receive(db, crypto.randomUUID(), baseForm({ supplier })), { code: "23505" });
  }
  assert.equal((await product(db, cheese)).stock_milli, 12000);
});

test("Recepción pide confirmar un comprobante que ya figura para otro proveedor", async (t) => {
  const db = await openDatabase(t);
  await receive(db, "00000000-0000-4000-8000-000000000103", baseForm());
  const other = baseForm({ supplier: "Lácteos del Norte" });
  await assert.rejects(receive(db, crypto.randomUUID(), other), { code: "P1403", message: /Distribuidora Sur/ });
  assert.equal((await product(db, cheese)).stock_milli, 12000);
  await receive(db, crypto.randomUUID(), { ...other, other_supplier_confirmed: true });
  assert.equal((await product(db, cheese)).stock_milli, 22000);
});

test("Recepción no registra nada si el total, la ganancia o el permiso fallan", async (t) => {
  const db = await openDatabase(t);
  await assert.rejects(receive(db, crypto.randomUUID(), baseForm({ declared_total_cents: 95001 })), { code: "P1405" });
  const noGain = baseForm({
    documents: ["0005-00002529"], declared_total_cents: null, initialize_stock: true,
    items: [{ product_id: ham, quantity_milli: 1500, invoice_cost_micros: 6000000000, discount_cents: 0 }],
  });
  await assert.rejects(receive(db, crypto.randomUUID(), noGain), { code: "P1404" });
  await assert.rejects(receive(db, crypto.randomUUID(), baseForm(), clerk), { code: "42501" });
  const repeated = baseForm({ declared_total_cents: null, items: [...baseForm().items, ...baseForm().items] });
  await assert.rejects(receive(db, crypto.randomUUID(), repeated), { code: "22023" });

  assert.equal((await product(db, cheese)).stock_milli, 2000);
  assert.equal((await product(db, ham)).stock_milli, null);
  assert.equal((await db.query("select count(*)::int as n from pos_private.real_receipts")).rows[0].n, 0);
  assert.equal((await db.query("select count(*)::int as n from pos_private.real_receipt_documents")).rows[0].n, 0);
});

test("Un artículo por kilo con conteo inicial toma el costo de la factura y su ganancia", async (t) => {
  const db = await openDatabase(t);
  await receive(db, crypto.randomUUID(), baseForm({
    documents: ["0005-00002530"], declared_total_cents: 900000, initialize_stock: true,
    items: [{ product_id: ham, quantity_milli: 1500, invoice_cost_micros: 6000000000, discount_cents: 0, gain_basis_points: 4000 }],
  }));
  // 1,5 kg x $6.000 = $9.000; price $6.000 x 1,40 = $8.400 per kg.
  assert.deepEqual(await product(db, ham), {
    stock_milli: 1500, average_cost_micros: 6000000000, last_purchase_cost_micros: 6000000000,
    gain_basis_points: 4000, price_cents: 840000,
  });
});

test("Las tablas de recepciones no se leen directamente desde una cuenta", async (t) => {
  const db = await openDatabase(t);
  await receive(db, crypto.randomUUID(), baseForm());
  for (const table of ["real_receipts", "real_receipt_documents", "real_receipt_items"]) {
    await assert.rejects(asUser(db, manager, `select * from pos_private.${table}`), { code: "42501" });
  }
});

test("La migración unifica los proveedores anteriores sin fallar ante duplicados ya registrados", async (t) => {
  const db = await openDatabase(t, async (database, filename) => {
    if (filename !== costsMigration) return;
    await database.exec(`
      insert into pos_private.real_receipts (id, operator_id, supplier, received_on, request) values
        ('00000000-0000-4000-8000-000000000201', '${manager}', 'Sur S.A.', '2026-11-01', '{}'),
        ('00000000-0000-4000-8000-000000000202', '${manager}', 'SUR SA', '2026-11-02', '{}'),
        ('00000000-0000-4000-8000-000000000203', '${manager}', 'Norte S.R.L.', '2026-11-03', '{}');
      insert into pos_private.real_receipt_documents (receipt_id, supplier_key, reference) values
        ('00000000-0000-4000-8000-000000000201', 'SUR S.A.', '0001-00000001'),
        ('00000000-0000-4000-8000-000000000202', 'SUR SA', '0001-00000001'),
        ('00000000-0000-4000-8000-000000000203', 'NORTE S.R.L.', '0001-00000002');
    `);
  });
  const { rows } = await db.query(
    "select supplier_key, reference from pos_private.real_receipt_documents order by reference, supplier_key");
  assert.deepEqual(rows, [
    { supplier_key: "SUR S.A.", reference: "0001-00000001" },
    { supplier_key: "SUR SA", reference: "0001-00000001" },
    { supplier_key: "NORTE", reference: "0001-00000002" },
  ]);
  await assert.rejects(receive(db, crypto.randomUUID(), baseForm({
    supplier: "Norte", documents: ["0001-00000002"], declared_total_cents: null,
  })), { code: "23505" });
});

test("Una factura y un remito del mismo proveedor pueden compartir número, pero no repetirse", async (t) => {
  const db = await openDatabase(t);
  await receive(db, crypto.randomUUID(), baseForm());
  const deliveryNote = baseForm({ document_type: "delivery_note", declared_total_cents: null });
  await receive(db, crypto.randomUUID(), deliveryNote);
  await assert.rejects(receive(db, crypto.randomUUID(), deliveryNote), { code: "23505" });
  await assert.rejects(receive(db, crypto.randomUUID(), baseForm({ document_type: null })), { code: "22023" });
  // Another supplier with the same number and type still needs confirmation; another type does not.
  await assert.rejects(receive(db, crypto.randomUUID(), baseForm({ supplier: "Norte" })), { code: "P1403" });
  assert.equal((await product(db, cheese)).stock_milli, 22000);
});

test("Un comprobante anterior a la migración, sin tipo, bloquea factura y remito", async (t) => {
  const db = await openDatabase(t, async (database, filename) => {
    if (filename !== costsMigration) return;
    await database.exec(`
      insert into pos_private.real_receipts (id, operator_id, supplier, received_on, request) values
        ('00000000-0000-4000-8000-000000000301', '${manager}', 'Distribuidora Sur', '2026-11-01', '{}');
      insert into pos_private.real_receipt_documents (receipt_id, supplier_key, reference) values
        ('00000000-0000-4000-8000-000000000301', 'DISTRIBUIDORA SUR', '0005-00002528');
    `);
  });
  for (const document_type of ["invoice", "delivery_note"]) {
    await assert.rejects(receive(db, crypto.randomUUID(), baseForm({ document_type })), { code: "23505" });
  }
  assert.equal((await product(db, cheese)).stock_milli, 2000);
});

test("Si entran un pack y su unidad, la unidad conserva el precio de su propia factura", async (t) => {
  const unit = "00000000-0000-4000-8000-000000000041";
  const pack = "00000000-0000-4000-8000-000000000042";
  const db = await openDatabase(t);
  await db.exec(`
    insert into public.pos_products (id, code, name, unit_type, price_cents, stock_milli, average_cost_micros,
      last_purchase_cost_micros, gain_basis_points, is_test) values
      ('${unit}', 'TEST-RCP-UNI', 'TEST-Unidad de pack', 'unit', 10000, 0, 0, null, 5000, false),
      ('${pack}', 'TEST-RCP-PACK', 'TEST-Pack de 3', 'unit', 30000, 0, 0, null, 5000, false);
    insert into pos_private.product_pack_links (pack_product_id, unit_product_id, units_per_pack)
      values ('${pack}', '${unit}', 3);
  `);
  const prices = async () => (await db.query(
    "select id, price_cents from public.pos_products where id in ($1, $2) order by id", [unit, pack])).rows
    .map((row) => row.price_cents);

  // Only the pack: $500 x 1,50 = $750 -> $800, and the existing link sets the unit to $800 / 3 -> $300.
  await receive(db, crypto.randomUUID(), baseForm({
    documents: ["0005-00000001"], declared_total_cents: 100000,
    items: [{ product_id: pack, quantity_milli: 2000, invoice_cost_micros: 500000000, gain_basis_points: null }],
  }));
  assert.deepEqual(await prices(), [30000, 80000]);

  // Pack and unit together: the unit keeps $100 x 1,50 = $150 -> $200 from its own invoice line.
  const receipt = await receive(db, crypto.randomUUID(), baseForm({
    documents: ["0005-00000002"], declared_total_cents: 160000,
    items: [
      { product_id: unit, quantity_milli: 6000, invoice_cost_micros: 100000000, gain_basis_points: null },
      { product_id: pack, quantity_milli: 2000, invoice_cost_micros: 500000000, gain_basis_points: null },
    ],
  }));
  assert.deepEqual(await prices(), [20000, 80000]);
  assert.equal(receipt.items.find((line) => line.product_id === unit).price_after_cents, 20000);
});

test("El conteo inicial se confirma producto por producto", async (t) => {
  const db = await openDatabase(t);
  const otherHam = "00000000-0000-4000-8000-000000000033";
  await db.exec(`insert into public.pos_products (id, code, name, unit_type, price_cents, stock_milli, average_cost_micros,
    gain_basis_points, is_test) values ('${otherHam}', 'TEST-RCP-3', 'TEST-Salame de recepción', 'kg', 100000, null, 0, 4000, false)`);
  const line = (product_id, initialize_stock) => ({
    product_id, quantity_milli: 1000, invoice_cost_micros: 1000000000, discount_cents: 0, gain_basis_points: 4000, initialize_stock,
  });
  const form = (items) => baseForm({ declared_total_cents: null, items });
  await assert.rejects(receive(db, crypto.randomUUID(), form([line(ham, true), line(otherHam, false)])), { code: "P1402" });
  assert.equal((await product(db, ham)).stock_milli, null);
  await receive(db, crypto.randomUUID(), form([line(ham, true), line(otherHam, true)]));
  assert.equal((await product(db, ham)).stock_milli, 1000);
  assert.equal((await product(db, otherHam)).stock_milli, 1000);
});

const saveProduct = (db, id, revision, form) =>
  asUser(db, manager, "select public.pos_save_real_product($1, $2, $3) as product", [id, revision, JSON.stringify(form)])
    .then(({ rows: [{ product: saved }] }) => saved);

const productForm = async (db, id, overrides = {}) => {
  const { rows: [row] } = await db.query("select * from public.pos_products where id = $1", [id]);
  return {
    form: {
      code: row.code, name: row.name, barcode: row.barcode, category: row.category, unit_type: row.unit_type,
      scale_plu: row.scale_plu, price_cents: Number(row.price_cents), active: row.active,
      average_cost_micros: row.average_cost_micros == null ? null : Number(row.average_cost_micros),
      last_purchase_cost_micros: row.last_purchase_cost_micros == null ? null : Number(row.last_purchase_cost_micros),
      gain_basis_points: row.gain_basis_points == null ? null : Number(row.gain_basis_points),
      stock_min_milli: row.stock_min_milli == null ? null : Number(row.stock_min_milli), ...overrides,
    },
    revision: Number(row.revision),
  };
};

test("El costo promedio no se cambia a mano y los cambios de costo o ganancia quedan registrados", async (t) => {
  const db = await openDatabase(t);
  for (const average of [null, 0, 99000000]) {
    const draft = await productForm(db, cheese, { average_cost_micros: average });
    await saveProduct(db, cheese, draft.revision, draft.form);
    assert.equal((await product(db, cheese)).average_cost_micros, 80000000);
  }
  assert.equal((await db.query("select count(*)::int as n from pos_private.product_cost_changes")).rows[0].n, 0);

  const changed = await productForm(db, cheese, { last_purchase_cost_micros: 90000000, gain_basis_points: 6000 });
  await saveProduct(db, cheese, changed.revision, changed.form);
  const { rows: [audit] } = await db.query("select * from pos_private.product_cost_changes");
  assert.equal(audit.changed_by, manager);
  assert.equal(Number(audit.last_cost_before_micros), 80000000);
  assert.equal(Number(audit.last_cost_after_micros), 90000000);
  assert.equal(Number(audit.gain_before_basis_points), 5000);
  assert.equal(Number(audit.gain_after_basis_points), 6000);
  assert.equal((await product(db, cheese)).average_cost_micros, 80000000);
  await assert.rejects(asUser(db, manager, "select * from pos_private.product_cost_changes"), { code: "42501" });

  const created = crypto.randomUUID();
  await saveProduct(db, created, null, { ...changed.form, code: "TEST-RCP-ALTA", barcode: null, average_cost_micros: 50000000 });
  assert.equal((await product(db, created)).average_cost_micros, 0);
});

test("Un código interno o de barras repetido se informa por su nombre", async (t) => {
  const db = await openDatabase(t);
  await db.exec(`update public.pos_products set barcode = '7790000000099' where id = '${ham}'`);
  const sameCode = await productForm(db, cheese, { code: "TEST-RCP-2" });
  await assert.rejects(saveProduct(db, cheese, sameCode.revision, sameCode.form), { code: "P1008" });
  const sameBarcode = await productForm(db, cheese, { barcode: "7790000000099" });
  await assert.rejects(saveProduct(db, cheese, sameBarcode.revision, sameBarcode.form), { code: "P1009" });
  const created = { ...sameCode.form, code: "TEST-RCP-NEW", barcode: "7790000000099", active: false };
  await assert.rejects(saveProduct(db, crypto.randomUUID(), null, created), { code: "P1009" });
});

test("Cada producto muestra su proveedor habitual y las últimas recepciones con su proveedor", async (t) => {
  const db = await openDatabase(t);
  await receive(db, "00000000-0000-4000-8000-000000000141", baseForm({ supplier: "TEST-Rim S.A.", received_on: "2026-12-01" }));
  await receive(db, "00000000-0000-4000-8000-000000000142", baseForm({
    supplier: "TEST-Distribuidora Norte", received_on: "2026-12-05", documents: ["0005-00009999"],
  }));

  // The usual supplier is chosen by hand; a known supplier keeps the spelling already in use.
  const draft = await productForm(db, cheese, { usual_supplier: "  test-rim   sa " });
  const saved = await saveProduct(db, cheese, draft.revision, draft.form);
  assert.equal(saved.usual_supplier, "TEST-Rim S.A.");

  const details = (await asUser(db, manager, "select public.pos_real_product_details($1) as d", [cheese])).rows[0].d;
  assert.equal(details.usual_supplier, "TEST-Rim S.A.");
  assert.deepEqual(details.receipts.map(({ supplier, received_on: on, quantity_milli: quantity }) => [supplier, on, quantity]), [
    ["TEST-Distribuidora Norte", "2026-12-05", 10000],
    ["TEST-Rim S.A.", "2026-12-01", 10000],
  ]);
  assert.equal(details.receipts[0].effective_cost_micros, 95000000);

  // Productos lists the known suppliers once each, and finds products by usual supplier.
  const page = (await asUser(db, manager, "select public.pos_real_products($1, 0) as p", ["rim"])).rows[0].p;
  assert.deepEqual(page.suppliers, ["TEST-Distribuidora Norte", "TEST-Rim S.A."]);
  assert.deepEqual(page.products.map(({ id, usual_supplier: supplier }) => [id, supplier]), [[cheese, "TEST-Rim S.A."]]);

  // A sheet that does not send the field keeps it; an empty field clears it.
  const old = await productForm(db, cheese);
  delete old.form.usual_supplier;
  assert.equal((await saveProduct(db, cheese, old.revision, old.form)).usual_supplier, "TEST-Rim S.A.");
  const cleared = await productForm(db, cheese, { usual_supplier: "" });
  assert.equal((await saveProduct(db, cheese, cleared.revision, cleared.form)).usual_supplier, null);

  // A new supplier is kept as typed, and a new product can have one too.
  const created = crypto.randomUUID();
  const fresh = await saveProduct(db, created, null, {
    ...cleared.form, code: "TEST-RCP-PROV", barcode: null, usual_supplier: "TEST-Lácteos Nuevos",
  });
  assert.equal(fresh.usual_supplier, "TEST-Lácteos Nuevos");
  await assert.rejects(saveProduct(db, created, Number(fresh.revision), {
    ...cleared.form, code: "TEST-RCP-PROV", barcode: null, usual_supplier: "X".repeat(151),
  }), { code: "22023" });
  await assert.rejects(asUser(db, clerk, "select public.pos_real_product_details($1)", [cheese]), { code: "42501" });
});

test("Compras reconoce un proveedor nuevo con la misma regla que la base", async (t) => {
  const db = await openDatabase(t);
  const names = ["TEST-Rim S.A.", "test rim sa", "TEST-Lácteos Ñandú S.R.L.", "  TEST  Norte  SAIC ", "TEST-Sur SA SRL", "TEST.Distribuidora"];
  for (const name of names) {
    const { rows: [{ key }] } = await db.query("select pos_private.receipt_supplier_key($1) as key", [name]);
    assert.equal(supplierKey(name), key, name);
  }
  assert.equal(isNewSupplier("test-rim sa", ["TEST-Rim S.A."]), false);
  assert.equal(isNewSupplier("TEST-Rim Norte", ["TEST-Rim S.A."]), true);
  assert.equal(isNewSupplier("  ", ["TEST-Rim S.A."]), false);
});

test("Un producto creado desde Compras, sin código interno visible, entra en la misma recepción", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  // The sheet sends a placeholder code; the database assigns the next free number.
  const created = await saveProduct(db, id, null, {
    code: id, name: "TEST-Mortadela nueva", barcode: "7790000000123", category: null, unit_type: "kg", scale_plu: null,
    price_cents: 0, active: false, last_purchase_cost_micros: null, gain_basis_points: 4000, stock_min_milli: 0,
    usual_supplier: "TEST-Proveedor nuevo",
  });
  assert.equal(created.code, "1");
  const receipt = await receive(db, "00000000-0000-4000-8000-000000000151", baseForm({
    supplier: "TEST-Proveedor nuevo", declared_total_cents: null, initialize_stock: false,
    items: [{ product_id: id, quantity_milli: 2500, invoice_cost_micros: 1000000000, discount_cents: 0, gain_basis_points: 4000, initialize_stock: true }],
  }));
  assert.equal(receipt.supplier, "TEST-Proveedor nuevo");
  assert.deepEqual(await product(db, id), {
    stock_milli: 2500, average_cost_micros: 1000000000, last_purchase_cost_micros: 1000000000,
    gain_basis_points: 4000, price_cents: 140000,
  });

  // With its price set by the receipt, the new product is activated for Caja; others are left as they are.
  const ids = productsToActivate(receipt.items, [id]);
  assert.deepEqual(ids, [id]);
  assert.deepEqual(productsToActivate([{ product_id: id, price_after_cents: 0 }, { product_id: cheese, price_after_cents: 9000 }], [id]), []);
  const details = (await asUser(db, manager, "select public.pos_real_product_details($1) as d", [id])).rows[0].d;
  assert.equal(details.active, false);
  const activated = (await asUser(db, manager, "select public.pos_save_real_product_price($1, $2, $3, true) as p",
    [id, details.revision, details.price_cents])).rows[0].p;
  assert.deepEqual([activated.active, activated.price_cents], [true, 140000]);
});

const suppliers = (db, query = "", user = manager) =>
  asUser(db, user, "select public.pos_real_suppliers($1) as list", [query]).then(({ rows: [{ list }] }) => list);
const saveSupplier = (db, revision, form) =>
  asUser(db, manager, "select public.pos_save_real_supplier($1, $2) as supplier", [revision, JSON.stringify(form)])
    .then(({ rows: [{ supplier }] }) => supplier);

test("Proveedores lista los proveedores reales y guarda su ficha", async (t) => {
  const db = await openDatabase(t);
  await receive(db, "00000000-0000-4000-8000-000000000171", baseForm({ supplier: "TEST-Rim S.A.", received_on: "2026-12-01" }));
  await receive(db, "00000000-0000-4000-8000-000000000172", baseForm({
    supplier: "TEST-Rim S.A.", received_on: "2026-12-07", documents: ["0005-00007777"],
  }));

  // A supplier known from receipts is listed without a sheet, with its receipts.
  let [rim] = await suppliers(db);
  assert.equal(rim.name, "TEST-Rim S.A.");
  assert.equal(rim.revision, null);
  assert.equal(rim.receipt_count, 2);
  assert.equal(rim.last_received_on, "2026-12-07");

  // Its sheet keeps the spelling in use, cleans the CUIT and is idempotent on retry.
  const sheet = { name: "test-rim sa", legal_name: "TEST-Rim Sociedad Anónima", cuit: "20-11111111-2", phone: "1100000000",
    email: "Compras@Rim.test", contact_name: "TEST-Contacto", address: "", notes: "" };
  const saved = await saveSupplier(db, null, sheet);
  assert.equal(saved.name, "TEST-Rim S.A.");
  assert.equal(saved.cuit, "20111111112");
  assert.equal(saved.email, "compras@rim.test");
  assert.equal(saved.address, null);
  assert.equal((await saveSupplier(db, null, sheet)).revision, saved.revision);
  await assert.rejects(saveSupplier(db, null, { ...sheet, phone: "1199999999" }), { code: "P1203" });

  // Edit with the current revision; a stale revision is rejected.
  const edited = await saveSupplier(db, Number(saved.revision), { ...sheet, phone: "1122222222" });
  assert.equal(edited.phone, "1122222222");
  await assert.rejects(saveSupplier(db, Number(saved.revision), sheet), { code: "P1003" });

  // Invalid CUIT or email, a CUIT in use by another supplier, and a clerk are rejected.
  await assert.rejects(saveSupplier(db, null, { name: "TEST-Otro", cuit: "20-11111111-3" }), { code: "P1201" });
  await assert.rejects(saveSupplier(db, null, { name: "TEST-Otro", cuit: "123" }), { code: "P1201" });
  await assert.rejects(saveSupplier(db, null, { name: "TEST-Otro", email: "sin-arroba" }), { code: "P1202" });
  await assert.rejects(saveSupplier(db, null, { name: "TEST-Otro", cuit: "20111111112" }), { code: "P1204" });
  await assert.rejects(saveSupplier(db, null, { name: "  " }), { code: "22023" });
  await assert.rejects(suppliers(db, "", clerk), { code: "42501" });

  // A supplier created in Proveedores is offered in Compras and Productos, and found by CUIT or name.
  await saveSupplier(db, null, { name: "TEST-Lácteos Nuevos" });
  const page = (await asUser(db, manager, "select public.pos_real_products('', 0) as p")).rows[0].p;
  assert.deepEqual(page.suppliers, ["TEST-Lácteos Nuevos", "TEST-Rim S.A."]);
  assert.deepEqual((await suppliers(db, "2011111")).map(({ name }) => name), ["TEST-Rim S.A."]);
  assert.deepEqual((await suppliers(db, "lacteos")).map(({ name, receipt_count: count }) => [name, count]), [["TEST-Lácteos Nuevos", 0]]);
  const draft = await productForm(db, cheese, { usual_supplier: "test lacteos nuevos" });
  assert.equal((await saveProduct(db, cheese, draft.revision, draft.form)).usual_supplier, "TEST-Lácteos Nuevos");
  [rim] = (await suppliers(db, "lacteos"));
  assert.equal(rim.product_count, 1);
});

test("Un producto nuevo recibe el próximo código interno libre", async (t) => {
  const db = await openDatabase(t);
  await db.exec("update public.pos_products set code = '0007' where id = '" + ham + "'");
  const { form } = await productForm(db, cheese, { barcode: null, name: "TEST-Alta automática" });
  const first = crypto.randomUUID();
  assert.equal((await saveProduct(db, first, null, { ...form, code: first })).code, "8");
  // Retrying the same creation keeps its code; the next product takes the following number.
  assert.equal((await saveProduct(db, first, null, { ...form, code: first })).code, "8");
  const second = crypto.randomUUID();
  assert.equal((await saveProduct(db, second, null, { ...form, code: second })).code, "9");
  // Editing keeps the assigned code.
  const edited = await productForm(db, second, { name: "TEST-Alta editada" });
  assert.equal((await saveProduct(db, second, edited.revision, edited.form)).code, "9");
});

test("Cualquier usuario de Caja ajusta el stock con un motivo", async (t) => {
  const db = await openDatabase(t);
  const adjust = (request, product, type, quantity, user = clerk) =>
    asUser(db, user, "select public.pos_adjust_real_stock($1, $2, $3, $4) as r", [request, product, type, quantity])
      .then(({ rows: [{ r }] }) => r);
  const breakage = crypto.randomUUID();
  assert.equal((await adjust(breakage, cheese, "breakage", 1000)).stock_milli, 1000);
  assert.equal((await adjust(breakage, cheese, "breakage", 1000)).stock_milli, 1000);
  await assert.rejects(adjust(breakage, cheese, "waste", 1000), { code: "23505" });
  assert.equal((await adjust(crypto.randomUUID(), cheese, "customer_return", 2000, manager)).stock_milli, 3000);
  // A recount sets the counted stock; counting the same stock changes nothing.
  assert.equal((await adjust(crypto.randomUUID(), cheese, "count", 7000)).stock_milli, 7000);
  assert.equal((await adjust(crypto.randomUUID(), cheese, "count", 7000)).id, null);
  assert.equal((await product(db, cheese)).stock_milli, 7000);
  const { rows } = await db.query(
    "select adjustment_type, quantity_milli::int as q, before_milli::int as b, after_milli::int as a, reason from pos_private.stock_adjustments order by created_at, before_milli desc");
  assert.deepEqual(rows.map(({ reason, q }) => [reason, q]), [["Rotura", -1000], ["Devolución de cliente", 2000], ["Recuento", 4000]]);
  const detail = (await asUser(db, manager, "select public.pos_real_stock_detail($1, 0) as d", [cheese])).rows[0].d;
  assert.equal(detail.movements.filter(({ kind }) => kind === "adjustment")[0].reference, "Recuento");

  await assert.rejects(adjust(crypto.randomUUID(), cheese, "breakage", 500), { code: "22023" });
  await assert.rejects(adjust(crypto.randomUUID(), cheese, "breakage", 0), { code: "22023" });
  await assert.rejects(adjust(crypto.randomUUID(), cheese, "robo", 1000), { code: "22023" });
  await assert.rejects(adjust(crypto.randomUUID(), ham, "waste", 1000), { code: "P1201" });
  await assert.rejects(asUser(db, clerk, "select pos_private.next_real_product_code()"), { code: "42501" });
});

test("Los productos que tenían su id como código reciben un número", async (t) => {
  const placeholder = "00000000-0000-4000-8000-000000000171";
  const db = await openDatabase(t, async (db, filename) => {
    if (filename !== "20261223120000_pos_product_codes_and_stock_adjustments.sql") return;
    await db.exec(`insert into public.pos_products (id, code, name, unit_type, price_cents, is_test) values
      ('${placeholder}', '${placeholder}', 'TEST-Sin número', 'unit', 0, false),
      ('00000000-0000-4000-8000-000000000172', '0012', 'TEST-Con código', 'unit', 0, false)`);
  });
  const { rows } = await db.query("select code from public.pos_products where id = $1", [placeholder]);
  assert.equal(rows[0].code, "13");
});
