import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createSimulatedFiscalCheckout } from "../server/fiscal/simulatedCheckout.mjs";
import { createGoogleDriveAuthorization } from "../server/backups/googleDriveAuthorization.mjs";
import { createDriveFolderConnection } from "../server/backups/driveFolderConnection.mjs";
import { createSupabaseDriveBackupStore } from "../server/backups/driveBackupWorker.mjs";
import { createSupabaseDriveAuthorizationStore } from "../server/backups/supabaseDriveAuthorizationStore.mjs";
import { buildCombinedPaymentPlan, buildSinglePaymentPlan } from "../src/data/paymentLogic.js";
import { checkoutRequest, inferScaleQuantity, scaleTicketQuantity, ticketItem } from "../src/web/checkoutModel.js";
import { readScaleLabel, scaleProduct } from "../src/web/scaleLabel.js";

const migrations = new URL("../supabase/migrations/", import.meta.url);
const clerk = "00000000-0000-4000-8000-000000000001";
const stranger = "00000000-0000-4000-8000-000000000002";
const manager = "00000000-0000-4000-8000-000000000003";
const unit = "00000000-0000-4000-8000-000000000011";
const weight = "00000000-0000-4000-8000-000000000012";
const item = (product_id, quantity_milli, price_cents, stock_ack_milli) =>
  ({ product_id, quantity_milli, price_cents, stock_ack_milli });
const order = [item(unit, 1000, 4000005), item(weight, 500, 19)];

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
    insert into auth.users values ('${clerk}'), ('${stranger}'), ('${manager}');
  `);
  for (const filename of (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort()) {
    await beforeMigration?.(db, filename);
    await db.exec(await readFile(new URL(filename, migrations), "utf8"));
  }
  await db.exec(`
    insert into pos_private.staff (user_id, can_manage) values ('${clerk}', false), ('${manager}', true);
    insert into public.pos_products (id, code, name, unit_type, price_cents, stock_milli, is_test) values
      ('${unit}', 'TEST-UNIT', 'TEST-Queso por unidad', 'unit', 4000005, 1000, true),
      ('${weight}', 'TEST-KG', 'TEST-Fiambre por peso', 'kg', 19, null, true),
      (gen_random_uuid(), 'EXCLUDED', 'Sintético excluido de Caja de prueba', 'kg', 19, null, false);
  `);
  return db;
}

async function asUser(db, user, fn, role = "authenticated") {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
    return fn(tx);
  });
}

test("Productos habilita un artículo real con precio y Caja registra su venta una sola vez", async (t) => {
  // Real sale prices are rounded up to the hundred pesos in the database, so the fixture uses $100,00.
  const db = await openDatabase(t);
  await db.exec("update public.pos_products set active = false where not is_test");
  const real = "00000000-0000-4000-8000-000000000019";
  await db.query(`insert into public.pos_products
    (id, code, name, barcode, unit_type, price_cents, stock_milli, is_test, active)
    values ($1, 'TEST-REAL-001', 'TEST-Importado', '7790000000013', 'unit', 0, 2000, false, false)`, [real]);
  const call = (user, sql, params = [], role) => asUser(db, user, (tx) => tx.query(sql, params), role);
  const list = (user) => call(user, "select * from public.pos_cashier_real_products(0)");
  const find = (user) => call(user, "select public.pos_real_products('7790000000013', 0) as page");
  const save = (user, id, revision, cents, active) => call(user,
    "select public.pos_save_real_product_price($1, $2, $3, $4) as product", [id, revision, cents, active]);
  const requestId = "00000000-0000-4000-8000-000000000029";
  const sell = (user, rows, subtotal = 10000, rpc = "pos_checkout_real_sale", id = requestId) => call(user,
    `select public.${rpc}($1, $2, $3, 'cash', null, null, 10300, null, 1::smallint) as receipt`,
    [id, JSON.stringify(rows), subtotal]);

  assert.deepEqual((await list(clerk)).rows, []);
  await assert.rejects(list(stranger), { code: "42501" });
  await assert.rejects(find(clerk), { code: "42501" });
  await assert.rejects(save(clerk, real, 1, 10000, true), { code: "42501" });
  const { rows: [{ page }] } = await find(manager);
  assert.equal(page.products.length, 1);
  assert.equal(page.products[0].id, real);
  assert.equal(page.products[0].price_cents, 0);
  const { revision } = page.products[0];
  await assert.rejects(save(manager, real, revision, 0, true), { code: "22023" });
  await assert.rejects(save(manager, unit, revision, 10000, true), { code: "P1003" });
  await save(manager, real, revision, 10000, false);
  assert.deepEqual((await list(clerk)).rows, []);
  await assert.rejects(sell(clerk, [item(real, 1000, 10000)]), { code: "22023" });
  await assert.rejects(save(manager, real, revision, 10000, true), { code: "P1003" });
  await save(manager, real, revision + 1, 10000, true);
  assert.equal((await list(clerk)).rows[0].id, real);
  assert.equal((await call(clerk, "select id from public.pos_products where id = $1", [real])).rows.length, 0);
  await assert.rejects(sell(stranger, [item(real, 1000, 10000)]), { code: "42501" });
  await assert.rejects(sell(clerk, [item(real, 1000, 9999)]), { code: "P1001" });
  await assert.rejects(sell(clerk, [item(real, 1000, 10000), item(weight, 1000, 19)], 10019), { code: "22023" });
  await assert.rejects(sell(clerk, [item(real, 1000, 10000)], 10000, "pos_checkout_test_sale_for_owner"), { code: "22023" });
  const [first, second] = await Promise.all([
    sell(clerk, [item(real, 1000, 10000)]),
    sell(clerk, [item(real, 1000, 10000)]),
  ]);
  const { receipt } = first.rows[0];
  assert.deepEqual(receipt, second.rows[0].receipt);
  assert.equal(receipt.real_sale, true);
  assert.equal(receipt.total_cents, 10000);
  assert.equal(receipt.change_cents, 300);
  assert.equal(receipt.owner_slot, 1);
  assert.equal((await list(clerk)).rows[0].stock_milli, 1000);
  const history = (await call(clerk, "select public.pos_real_sale_history('') as sales")).rows[0].sales;
  assert.equal(history.length, 1);
  assert.equal(history[0].items[0].code, "TEST-REAL-001");
  assert.equal(history[0].payments[0].payable_cents, 10000);
  assert.deepEqual((await call(clerk, "select public.pos_test_sale_history('') as sales")).rows[0].sales, []);
  assert.equal((await db.query("select count(*)::int as count from pos_private.stock_movements where product_id = $1", [real])).rows[0].count, 1);
});

test("Caja conserva el número fiscal reservado después de perder la respuesta", async (t) => {
  const db = await openDatabase(t);
  const requestId = "00000000-0000-4000-8000-000000000021";
  const otherRequestId = "00000000-0000-4000-8000-000000000022";
  const snapshot = { ticket: "TEST-FACTURA", totalCents: 12100 };
  const reserve = ({ actor = clerk, id = requestId, number = 17, date = "2026-12-04", data = snapshot,
    role = "service_role" } = {}) => asUser(db, actor, async (tx) => {
    const { rows: [row] } = await tx.query(
      "select public.pos_reserve_fiscal_test_invoice($1, $2, $3, $4, $5, $6, $7, $8) as reservation",
      [actor, id, "20111111112", 3, 6, number, date, JSON.stringify(data)],
    );
    return row.reservation;
  }, role);
  const load = (actor = clerk, role = "service_role") => asUser(db, actor, async (tx) => {
    const { rows: [row] } = await tx.query(
      "select public.pos_load_fiscal_test_reservation($1, $2) as reservation", [actor, requestId],
    );
    return row.reservation;
  }, role);

  for (const role of ["authenticated", "anon"]) {
    await assert.rejects(reserve({ role }), { code: "42501" });
    await assert.rejects(load(clerk, role), { code: "42501" });
    await assert.rejects(asUser(db, clerk, (tx) => tx.query("select * from pos_private.fiscal_reservations"), role),
      { code: "42501" });
  }

  const claims = await Promise.all([reserve(), reserve({ number: 18 })]);
  assert.equal(claims.filter((claim) => claim.should_send).length, 1);
  assert.equal(claims[1].document_number, claims[0].document_number);
  const saved = await load();
  assert.equal(saved.document_number, claims[0].document_number);
  assert.equal(saved.document_date, "2026-12-04");
  assert.deepEqual(saved.snapshot, snapshot);
  assert.equal(await load(manager), null);
  assert.deepEqual(await reserve({ number: 20, date: "2026-12-05" }), { ...saved, should_send: false });
  await assert.rejects(reserve({ data: { ...snapshot, totalCents: 11111 } }), { code: "22023" });
  await assert.rejects(reserve({ id: otherRequestId, actor: manager, number: 19 }), { code: "55000" });

  const { rows: [counts] } = await db.query(`select
    (select count(*)::int from pos_private.fiscal_reservations) as reservations,
    (select count(*)::int from pos_private.sales) as sales,
    (select count(*)::int from pos_private.sale_payments) as payments,
    (select stock_milli::int from public.pos_products where id = $1) as stock`, [unit]);
  assert.deepEqual(counts, { reservations: 1, sales: 0, payments: 0, stock: 1000 });
});

test("el simulador recupera A y B y cierra el ticket reservado una sola vez tras un fallo", async (t) => {
  const db = await openDatabase(t);
  const serverClient = {
    async rpc(operation, args, role = "service_role") {
      const parameters = Object.keys(args).map((name, index) => `${name} => $${index + 1}`);
      return asUser(db, clerk, async (tx) => {
        const { rows: [row] } = await tx.query(
          `select public.${operation}(${parameters.join(", ")}) as result`, Object.values(args),
        );
        return { data: row.result };
      }, role);
    },
  };
  const sent = Promise.withResolvers();
  const response = Promise.withResolvers();
  const authorizationCalls = [];
  const consultations = [];
  let lastNumber = 16;
  let approved = null;
  const simulator = {
    async lastNumber() { return lastNumber; },
    async authorize(document) {
      authorizationCalls.push(document);
      if (document.pointOfSale === 4) return { status: "rejected", document };
      if (document.type === 1) return { status: "authorized", document };
      sent.resolve(document);
      await response.promise;
      approved = { status: "authorized", document };
      throw new Error("TEST-Respuesta perdida");
    },
    async consult(document) { consultations.push(document); return approved; },
  };
  const checkout = (date) => createSimulatedFiscalCheckout({ serverClient, simulator, today: () => date });
  const submit = checkout("2026-12-04");
  const ticket = {
    operatorId: clerk,
    pointOfSale: 3,
    type: 6,
    checkout: {
      p_request_id: "00000000-0000-4000-8000-000000000023",
      p_items: order, p_subtotal_cents: 4000015, p_first_method: "cash", p_second_method: null,
      p_first_base_cents: null, p_cash_received_cents: 4100000, p_reference: "TEST-FACTURA", p_owner_slot: 2,
    },
  };
  const identity = { p_operator_id: clerk, p_request_id: ticket.checkout.p_request_id };
  const commercialState = async () => (await db.query(`select
    (select count(*)::int from pos_private.sales) as sales,
    (select count(*)::int from pos_private.sale_items) as items,
    (select count(*)::int from pos_private.sale_payments) as payments,
    (select count(*)::int from pos_private.stock_movements) as movements,
    (select count(*)::int from pos_private.fiscal_reservations where outcome = 'authorized') as authorized,
    (select stock_milli::int from public.pos_products where id = $1) as stock`, [unit])).rows[0];
  const openState = { sales: 0, items: 0, payments: 0, movements: 0, authorized: 0, stock: 1000 };

  await assert.rejects(submit({ ...ticket, operatorId: stranger }), { code: "42501" });
  await assert.rejects(submit({ ...ticket, checkout: { ...ticket.checkout, p_subtotal_cents: 1 } }), { code: "P1101" });
  await assert.rejects(submit({ ...ticket, checkout: { ...ticket.checkout, p_cash_received_cents: 1 } }), { code: "P1101" });
  assert.deepEqual(authorizationCalls, []);
  const first = submit(ticket);
  const document = await Promise.race([sent.promise, first]);
  try {
    assert.deepEqual(document, { pointOfSale: 3, type: 6, number: 17, date: "2026-12-04", totalCents: 3600013 });
    assert.deepEqual(await submit(ticket), { status: "uncertain", document });
    await assert.rejects(submit({ ...ticket, type: 1 }), { code: "22023" });
    await assert.rejects(serverClient.rpc("pos_checkout_test_sale_for_owner", ticket.checkout, "authenticated"), { code: "55000" });
    for (const role of ["anon", "authenticated"]) {
      await assert.rejects(serverClient.rpc("pos_settle_fiscal_test_sale",
        { ...identity, p_document: document, p_status: "authorized" }, role), { code: "42501" });
    }
    await assert.rejects(serverClient.rpc("pos_settle_fiscal_test_sale",
      { ...identity, p_document: { ...document, number: 18 }, p_status: "authorized" }), { code: "22023" });
    assert.deepEqual(await commercialState(), openState);
  } finally {
    response.resolve();
  }
  assert.deepEqual(await first, { status: "uncertain", document });

  const afterRestart = checkout("2026-12-05");
  await db.exec(`update public.pos_products set price_cents = 5000000, stock_milli = 0 where id = '${unit}'`);
  await assert.rejects(afterRestart(ticket), { code: "P1002" });
  assert.deepEqual(await commercialState(), { ...openState, stock: 0 });
  await db.exec(`
    update public.pos_products set stock_milli = 1000 where id = '${unit}';
    create function pos_private.fail_fiscal_save() returns trigger language plpgsql as
    $$ begin raise exception 'TEST-Fallo después de escribir stock y pagos'; end; $$;
    create trigger fail_fiscal_save before update on pos_private.fiscal_reservations
    for each row when (new.outcome = 'authorized') execute function pos_private.fail_fiscal_save();
  `);
  await assert.rejects(afterRestart(ticket), /TEST-Fallo/);
  assert.deepEqual(await commercialState(), openState);
  await db.exec("drop trigger fail_fiscal_save on pos_private.fiscal_reservations");
  approved = { status: "authorized", document: { ...document, number: 18 } };
  assert.deepEqual(await afterRestart(ticket), { status: "uncertain", document });
  approved = { status: "authorized", document };
  const [settled, duplicate] = await Promise.all([afterRestart(ticket), afterRestart(ticket)]);
  assert.deepEqual(duplicate, settled);
  assert.equal(settled.status, "authorized");
  assert.deepEqual(settled.document, document);
  assert.deepEqual({ ...settled.sale, id: "SAVED", sale_number: "SAVED" }, {
    id: "SAVED", sale_number: "SAVED", owner_slot: 2, reference: "TEST-FACTURA", total_cents: 3600013, change_cents: 499987,
  });
  approved = null;
  assert.deepEqual(await afterRestart(ticket), settled);
  assert.deepEqual(authorizationCalls, [document]);
  assert.ok(consultations.length >= 4 && consultations.every((consulted) => consulted.date === document.date && consulted.number === document.number));
  assert.deepEqual(await commercialState(), { sales: 1, items: 2, payments: 1, movements: 1, authorized: 1, stock: 0 });
  const next = {
    ...ticket,
    checkout: { ...ticket.checkout, p_items: [order[1]], p_subtotal_cents: 10, p_cash_received_cents: 10,
      p_request_id: "00000000-0000-4000-8000-000000000024" },
  };
  const rejected = await afterRestart({ ...next, pointOfSale: 4 });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.document.date, "2026-12-05");
  assert.deepEqual(await commercialState(), { sales: 1, items: 2, payments: 1, movements: 1, authorized: 1, stock: 0 });
  lastNumber = 17;
  const invoiceA = await afterRestart({ ...next, type: 1, checkout: {
    ...next.checkout, p_request_id: "00000000-0000-4000-8000-000000000025",
  } });
  assert.equal(invoiceA.document.type, 1);
  assert.equal(invoiceA.status, "authorized");
  assert.deepEqual(await commercialState(), { sales: 2, items: 3, payments: 2, movements: 1, authorized: 2, stock: 0 });
});

test("el servidor guarda en Supabase una autorización de Drive de uso único por negocio", async (t) => {
  const db = await openDatabase(t);
  const tokenUrl = "https://oauth2.googleapis.com/token";
  const driveScope = "https://www.googleapis.com/auth/drive.file";
  const client = {
    async rpc(operation, args) {
      const names = Object.keys(args).map((name, index) => `${name} => $${index + 1}`);
      try {
        const { rows } = await asUser(db, manager, (tx) => tx.query(
          `select public.${operation}(${names.join(", ")}) as result`, Object.values(args),
        ), "service_role");
        return { data: rows[0].result };
      } catch (error) {
        return { error };
      }
    },
  };
  const store = createSupabaseDriveAuthorizationStore(client);
  let exchanges = 0;
  const authorization = createGoogleDriveAuthorization({
    ...store,
    clientId: "TEST-APP", clientSecret: "TEST-SECRET", redirectUri: "https://pos.example.test/drive/callback",
    encryptionKey: Buffer.alloc(32, 42),
    async fetcher(url, request) {
      assert.equal(url, tokenUrl);
      exchanges++;
      if (request.body.get("grant_type") === "refresh_token") {
        assert.equal(request.body.get("refresh_token"), "TEST-REFRESH");
      }
      return Response.json({
        access_token: "TEST-ACCESS", refresh_token: "TEST-REFRESH", token_type: "Bearer", scope: driveScope,
      });
    },
  });
  const owner = { shopId: "TEST-SHOP", actorId: manager };
  const begin = async () => new URL(await authorization.start(owner)).searchParams.get("state");
  await assert.rejects(authorization.start({ ...owner, actorId: clerk }), { code: "forbidden" });
  const replaced = await begin();
  const state = await begin();
  const parameters = { ...owner, state, code: "TEST-CODE" };
  await assert.rejects(authorization.complete({ ...parameters, state: replaced }), { code: "invalid_attempt" });
  await assert.rejects(authorization.complete({ ...parameters, shopId: "TEST-OTHER-SHOP" }), { code: "invalid_attempt" });

  const outcomes = await Promise.allSettled([authorization.complete(parameters), authorization.complete(parameters)]);
  assert.equal(outcomes.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(outcomes.find(({ status }) => status === "rejected").reason.code, "invalid_attempt");
  assert.equal(exchanges, 1);
  const credentials = () => db.query(
    "select shop_id as \"shopId\", encrypted_token as \"encryptedToken\" from pos_backup_private.drive_pending_credentials",
  );
  const { rows: [saved] } = await credentials();
  assert.equal(saved.shopId, owner.shopId);
  assert.match(saved.encryptedToken, /^v1\./);
  assert.equal(await authorization.refresh(saved), "TEST-ACCESS");
  await authorization.complete({ ...parameters, state: await begin() });
  const { rows: [updated] } = await credentials();
  assert.notEqual(updated.encryptedToken, saved.encryptedToken);

  const expired = await begin();
  await db.exec("update pos_backup_private.drive_attempts set expires_at = now() - interval '1 minute'");
  await assert.rejects(authorization.complete({ ...parameters, state: expired }), { code: "invalid_attempt" });
  const revoked = { ...parameters, state: await begin() };
  await db.query("update pos_private.staff set can_manage = false where user_id = $1", [manager]);
  await assert.rejects(authorization.complete(revoked), { code: "invalid_attempt" });
  await assert.rejects(store.credentials.savePending({ ...owner, encryptedToken: saved.encryptedToken }), { code: "forbidden" });
  await assert.rejects(store.credentials.status(owner), { code: "forbidden" });
  await db.query("update pos_private.staff set can_manage = true where user_id = $1", [manager]);

  const accountKey = "a".repeat(43);
  const identity = { ...owner, accountKey };
  const reserved = await Promise.all(["TEST-FOLDER-A", "TEST-FOLDER-B"].map((candidate) =>
    store.reservations.reserve({ ...identity, candidate })));
  const [folderId] = reserved;
  assert.equal(reserved[1], folderId);
  assert.equal(await store.reservations.find(identity), folderId);
  assert.equal(await store.reservations.find({ ...identity, shopId: "TEST-OTHER-SHOP" }), null);
  assert.equal(await store.credentials.status(owner), "pending_folder");
  assert.equal(await store.credentials.activate({ ...identity, folderId, encryptedToken: saved.encryptedToken }), false);
  const connection = createDriveFolderConnection({ credentials: store.credentials, authorization,
    folder: { async ensure({ accessToken }) {
      assert.equal(accessToken, "TEST-ACCESS");
      return { accountKey, folderId };
    } },
  });
  assert.deepEqual(await Promise.all([connection.prepare(owner), connection.prepare(owner)]), ["ready", "ready"]);
  assert.equal(await connection.status(owner), "ready");
  assert.equal(await connection.prepare(owner), "ready");
  assert.equal(await store.credentials.loadPending(owner), null);
  const { rows: installed } = await db.query("select shop_id, account_key, encrypted_token from pos_backup_private.drive_connections");
  assert.deepEqual(installed, [{ shop_id: owner.shopId, account_key: accountKey, encrypted_token: updated.encryptedToken }]);

  const backups = createSupabaseDriveBackupStore(client);
  const active = await backups.connection(owner.shopId);
  assert.deepEqual(active, { shopId: owner.shopId, accountKey, folderId, encryptedToken: updated.encryptedToken });
  assert.equal(await backups.connection("TEST-OTHER-SHOP"), null);
  assert.equal(await authorization.refresh(active), "TEST-ACCESS");
  const archive = { ...identity, folderId, date: "2026-12-04" };
  const ids = await Promise.all(["TEST-FILE-A", "TEST-FILE-B"].map((id) => backups.reserveFileId(archive, async () => id)));
  assert.equal(ids[0], ids[1]);
  const afterRestart = createSupabaseDriveBackupStore(client);
  assert.equal(await afterRestart.reserveFileId(archive, () => assert.fail("La reserva ya existe.")), ids[0]);
  assert.equal(await backups.reserveFileId({ ...archive, date: "2026-12-05" }, async () => "TEST-NEXT"), "TEST-NEXT");
  await assert.rejects(backups.reserveFileId({ ...archive, folderId: "TEST-OTHER-FOLDER" }, () => assert.fail()), {
    code: "connection_changed",
  });
  await db.query("delete from pos_backup_private.drive_connections where shop_id = $1", [owner.shopId]);
  await assert.rejects(afterRestart.reserveFileId(archive, () => assert.fail()), { code: "connection_changed" });
});

test("la API pública de Supabase no da acceso a las autorizaciones de respaldo", async (t) => {
  const db = await openDatabase(t);
  for (const role of ["anon", "authenticated"]) {
    for (const statement of [
      "select verifier from pos_backup_private.drive_attempts",
      "select encrypted_token from pos_backup_private.drive_pending_credentials",
      "select encrypted_token from pos_backup_private.drive_connections",
      "select folder_id from pos_backup_private.drive_folders",
      "select file_id from pos_backup_private.drive_daily_archives",
      "select public.pos_drive_start_attempt(null, null, null, null)",
      "select public.pos_drive_consume_attempt(null, null, null)",
      "select public.pos_drive_save_pending(null, null, null)",
      "select public.pos_drive_connection_state(null, null)",
      "select public.pos_drive_load_pending(null, null)",
      "select public.pos_drive_reserve_folder(null, null, null, null)",
      "select public.pos_drive_activate_folder(null, null, null, null, null)",
      "select public.pos_drive_load_backup_connection(null)",
      "select public.pos_drive_reserve_archive(null, null, null, null, null)",
    ]) {
      await assert.rejects(asUser(db, manager, (tx) => tx.query(statement), role), { code: "42501" });
    }
  }
});

async function checkout(tx, id, items = order, subtotal = 4000015, first = "cash",
  second = null, firstBase = null, cash = null) {
  const result = await tx.query(
    "select public.pos_checkout_test_sale($1, $2, $3, $4, $5, $6, $7) as receipt",
    [id, JSON.stringify(items), subtotal, first, second, firstBase, cash],
  );
  return result.rows[0].receipt;
}

async function counts(db) {
  const { rows } = await db.query(`
    select (select count(*)::int from pos_private.sales) as sales,
           (select count(*)::int from pos_private.sale_items) as items,
           (select count(*)::int from pos_private.sale_payments) as payments,
           (select count(*)::int from pos_private.stock_movements) as movements,
           (select stock_milli::int from public.pos_products where id = $1) as stock
  `, [unit]);
  return rows[0];
}

test("los tres dueños cobran importes variables con renglones separados y sin movimientos propios", async (t) => {
  const db = await openDatabase(t);
  const productId = crypto.randomUUID();
  const save = (actor) => asUser(db, actor, async (tx) => (await tx.query(
    "select public.pos_save_test_product($1, null, $2) as product",
    [productId, { name: "TEST-Varios", code: "TEST-VARIOS", unit_type: "variable", controls_stock: true, active: true }],
  )).rows[0].product);
  await assert.rejects(save(clerk), { code: "42501" });
  const product = await save(manager);
  assert.equal(product.price_cents, 0);
  assert.equal(product.stock_milli, null);
  const first = { product_id: productId, quantity_milli: 1000, variable_amount_cents: 350005 };
  const second = { ...first, variable_amount_cents: 495 };
  const confirm = (actor, request, slot, items, subtotal = 350500) => asUser(db, actor, async (tx) => (await tx.query(
    "select public.pos_checkout_test_sale_for_owner($1, $2, $3, 'cash', 'transfer', 500, null, null, $4::smallint) as receipt",
    [request, JSON.stringify(items), subtotal, slot],
  )).rows[0].receipt);
  const request = crypto.randomUUID();
  await assert.rejects(confirm(stranger, request, 1, [first, second]), { code: "42501" });
  for (const invalid of [{ quantity_milli: 2000 }, { variable_amount_cents: 0 }, { variable_amount_cents: -1 },
    { variable_amount_cents: null }, { variable_amount_cents: 9007199254740992 }, { price_cents: 0 }]) {
    await assert.rejects(confirm(clerk, request, 1, [{ ...first, ...invalid }, second]), { code: "22023" });
  }
  await assert.rejects(confirm(clerk, request, 1, [{ ...first, product_id: unit }, second]), { code: "P1001" });
  await assert.rejects(confirm(clerk, request, 1, [first, second], 350501), { code: "P1001" });
  assert.deepEqual(await counts(db), { sales: 0, items: 0, payments: 0, movements: 0, stock: 1000 });
  const mixed = [first, second, item(unit, 1000, 4000005)];
  const requests = [request, crypto.randomUUID(), crypto.randomUUID()];
  for (const [index, id] of requests.entries()) {
    const slot = index + 1;
    const items = slot === 1 ? mixed : [first, second];
    const subtotal = slot === 1 ? 4350505 : 350500;
    const receipt = await confirm(clerk, id, slot, items, subtotal);
    assert.equal(receipt.owner_slot, slot);
    assert.equal(receipt.change_cents, null);
    assert.deepEqual(await confirm(clerk, id, slot, items, subtotal), receipt);
    await assert.rejects(confirm(clerk, id, slot, [second, first], subtotal), { code: "23505" });
    const history = await asUser(db, clerk, async (tx) => (await tx.query(
      "select public.pos_test_sale_history($1) as sales", [receipt.id],
    )).rows[0].sales);
    assert.equal(history[0].owner_slot, slot);
    const amounts = history[0].items.filter(({ unit_type }) => unit_type === "variable").map(({ subtotal_cents }) => Number(subtotal_cents));
    assert.deepEqual(amounts.sort((a, b) => a - b), [495, 350005]);
  }
  assert.deepEqual(await counts(db), { sales: 3, items: 7, payments: 6, movements: 1, stock: 0 });
});

test("Productos crea un importe variable real, Caja lo lista y lo cobra sin precio ni stock", async (t) => {
  const db = await openDatabase(t);
  const call = (user, sql, params = []) => asUser(db, user, (tx) => tx.query(sql, params));
  const save = (id, revision, form) => call(manager, "select public.pos_save_real_product($1, $2, $3) as product",
    [id, revision, JSON.stringify(form)]).then(({ rows: [{ product }] }) => product);
  const form = { code: "TEST-VARIOS-REAL", name: "TEST-Varios", unit_type: "variable", price_cents: 0, active: true,
    stock_min_milli: null, last_purchase_cost_micros: null, gain_basis_points: null };
  const varios = crypto.randomUUID();
  for (const invalid of [{ price_cents: 10000 }, { stock_min_milli: 1000 }, { scale_plu: "00012" }]) {
    await assert.rejects(save(varios, null, { ...form, ...invalid }), { code: "22023" });
  }
  const created = await save(varios, null, form);
  assert.equal(created.price_cents, 0);
  assert.equal(created.stock_milli, null);
  const listed = (await call(clerk, "select * from public.pos_cashier_real_products(0)")).rows;
  assert.ok(listed.some(({ id, unit_type }) => id === varios && unit_type === "variable"));

  const line = (cents) => ({ product_id: varios, quantity_milli: 1000, variable_amount_cents: cents });
  const sell = (id, items, subtotal) => call(clerk,
    "select public.pos_checkout_real_sale($1, $2, $3, 'cash', null, null, null, null, 2::smallint) as receipt",
    [id, JSON.stringify(items), subtotal]).then(({ rows: [{ receipt }] }) => receipt);
  await assert.rejects(sell(crypto.randomUUID(), [{ ...line(500), price_cents: 0 }], 500), { code: "22023" });
  const request = crypto.randomUUID();
  const receipt = await sell(request, [line(350005), line(495)], 350500);
  assert.equal(receipt.total_cents, 350500);
  assert.deepEqual(await sell(request, [line(350005), line(495)], 350500), receipt);
  const history = (await call(clerk, "select public.pos_real_sale_history('') as sales")).rows[0].sales;
  assert.deepEqual(history[0].items.map(({ subtotal_cents }) => Number(subtotal_cents)).sort((a, b) => a - b), [495, 350005]);
  assert.equal((await db.query("select count(*)::int as n from pos_private.stock_movements where product_id = $1", [varios])).rows[0].n, 0);

  // A unit product without stock can become variable; its price goes to 0 and it stops counting stock.
  const loose = crypto.randomUUID();
  await db.query(`insert into public.pos_products (id, code, name, unit_type, price_cents, stock_milli, is_test, active)
    values ($1, 'TEST-SUELTO', 'TEST-Suelto', 'unit', 20000, 0, false, true)`, [loose]);
  const { rows: [{ revision }] } = await db.query("select revision::int from public.pos_products where id = $1", [loose]);
  const switched = await save(loose, revision, { ...form, code: "TEST-SUELTO", name: "TEST-Suelto" });
  assert.equal(switched.unit_type, "variable");
  assert.equal(switched.price_cents, 0);
  assert.equal(switched.stock_milli, null);
  const back = await save(loose, switched.revision, { ...form, code: "TEST-SUELTO", name: "TEST-Suelto", unit_type: "unit", price_cents: 30000 });
  assert.equal(back.unit_type, "unit");
  assert.equal(back.price_cents, 30000);
});

test("una venta cobrada sin conexión se registra una sola vez, al precio cobrado y con su hora", async (t) => {
  const db = await openDatabase(t);
  const real = crypto.randomUUID();
  await db.query(`insert into public.pos_products (id, code, name, unit_type, price_cents, stock_milli, is_test, active)
    values ($1, 'TEST-SIN-CONEXION', 'TEST-Queso', 'unit', 10000, 1000, false, true)`, [real]);
  const sell = (id, rows, subtotal, soldAt) => asUser(db, clerk, (tx) => tx.query(
    `select public.pos_checkout_real_sale(p_request_id => $1, p_items => $2, p_subtotal_cents => $3, p_first_method => 'cash',
      p_second_method => null, p_first_base_cents => null, p_cash_received_cents => null, p_reference => null,
      p_owner_slot => 2::smallint, p_sold_at => $4) as receipt`,
    [id, JSON.stringify(rows), subtotal, soldAt])).then(({ rows: [{ receipt }] }) => receipt);
  const saved = async (id) => (await db.query("select * from pos_private.sales where request_id = $1", [id])).rows[0];
  const stock = async () => (await db.query("select stock_milli::int as stock from public.pos_products where id = $1", [real])).rows[0].stock;
  const hourAgo = new Date(Date.now() - 3600000);

  // The answer to the first attempt was lost: the resend with the charge time returns the same sale.
  const lost = crypto.randomUUID();
  const first = await sell(lost, [item(real, 1000, 10000)], 10000, null);
  assert.deepEqual(await sell(lost, [item(real, 1000, 10000)], 10000, hourAgo), first);
  assert.equal((await saved(lost)).registered_at, null);
  assert.equal(await stock(), 0);

  await db.query("update public.pos_products set price_cents = 20000, active = false where id = $1", [real]);
  const offline = crypto.randomUUID();
  await assert.rejects(sell(offline, [item(real, 2000, 10000)], 20000, null), { code: "22023" });
  const receipt = await sell(offline, [item(real, 2000, 10000)], 20000, hourAgo);
  assert.equal(receipt.total_cents, 20000);
  assert.deepEqual(await sell(offline, [item(real, 2000, 10000)], 20000, hourAgo), receipt);
  const sale = await saved(offline);
  assert.equal(sale.created_at.getTime(), hourAgo.getTime());
  assert.ok(sale.registered_at > sale.created_at);
  assert.equal(sale.owner_slot, 2);
  assert.equal(await stock(), -2000);
  await assert.rejects(sell(offline, [item(real, 1000, 10000)], 10000, hourAgo), { code: "23505" });
  await assert.rejects(sell(crypto.randomUUID(), [item(real, 1000, 10000)], 9900, hourAgo), { code: "P1001" });
  await assert.rejects(sell(crypto.randomUUID(), [item(real, 1000, 0)], 100, hourAgo), { code: "22023" });

  // A wrong PC clock does not date the sale.
  for (const wrong of [new Date(Date.now() + 86400000), new Date("2009-01-01")]) {
    const id = crypto.randomUUID();
    await sell(id, [item(real, 1000, 10000)], 10000, wrong);
    assert.ok(Math.abs(Date.now() - (await saved(id)).created_at.getTime()) < 60000);
  }

  // With connection the usual checks stay.
  await db.query("update public.pos_products set active = true where id = $1", [real]);
  await assert.rejects(sell(crypto.randomUUID(), [item(real, 1000, 10000)], 10000, null), { code: "P1001" });
  await assert.rejects(sell(crypto.randomUUID(), [item(real, 1000, 20000)], 20000, null), { code: "P1002" });
  await assert.rejects(asUser(db, stranger, (tx) => tx.query(
    "select public.pos_checkout_real_sale($1, '[]', 1, 'cash', null, null, null, null, 1::smallint, now())", [crypto.randomUUID()])), { code: "42501" });
});

test("la referencia de venta se valida, se guarda con el cobro y se conserva en reintentos", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  const confirm = (actor, reference) => asUser(db, actor, async (tx) =>
    (await tx.query("select public.pos_checkout_test_sale_with_reference($1, $2, 4000015, 'cash', null, null, null, $3) as receipt",
      [id, JSON.stringify(order), reference])).rows[0].receipt);
  await assert.rejects(confirm(stranger, "TEST-Pedido"), { code: "42501" });
  await assert.rejects(confirm(clerk, "x".repeat(33)), { code: "22023" });
  assert.equal((await counts(db)).sales, 0);
  const receipt = await confirm(clerk, " TEST-Pedido 42 ");
  assert.equal(receipt.reference, "TEST-Pedido 42");
  assert.deepEqual(await confirm(clerk, "TEST-Pedido 42"), receipt);
  await assert.rejects(confirm(clerk, "TEST-Otro pedido"), { code: "23505" });
  await assert.rejects(asUser(db, clerk, (tx) => checkout(tx, id)), { code: "23505" });
  assert.equal((await counts(db)).sales, 1);
  assert.equal((await db.query("select reference from pos_private.sales where id = $1", [receipt.id])).rows[0].reference, receipt.reference);
});

test("Caja guarda el dueño de la venta y la cuenta que cobró en la misma confirmación", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  const confirm = (actor, slot) => asUser(db, actor, async (tx) =>
    (await tx.query("select public.pos_checkout_test_sale_for_owner($1, $2, 4000015, 'cash', null, null, null, 'TEST-Dueño', $3::smallint) as receipt",
      [id, JSON.stringify(order), slot])).rows[0].receipt);
  await assert.rejects(confirm(stranger, 2), { code: "42501" });
  await assert.rejects(confirm(clerk, 4), { code: "22023" });
  await assert.rejects(confirm(clerk, null), { code: "22023" });
  assert.equal((await counts(db)).sales, 0);
  const [receipt, repeated] = await Promise.all([confirm(clerk, 2), confirm(clerk, 2)]);
  assert.equal(receipt.owner_slot, 2);
  assert.deepEqual(repeated, receipt);
  assert.deepEqual(await confirm(clerk, 2), receipt);
  await assert.rejects(confirm(clerk, 1), { code: "23505" });
  assert.deepEqual(await counts(db), { sales: 1, items: 2, payments: 1, movements: 1, stock: 0 });
  const { rows } = await db.query("select owner_slot, operator_id, reference from pos_private.sales where id = $1", [receipt.id]);
  assert.deepEqual(rows, [{ owner_slot: 2, operator_id: clerk, reference: "TEST-Dueño" }]);
});

test("Caja de prueba exige pertenencia y concede solo lectura del catálogo autorizado", async (t) => {
  const db = await openDatabase(t);
  const requestId = crypto.randomUUID();
  await assert.rejects(asUser(db, "", (tx) => checkout(tx, requestId), "anon"), { code: "42501" });
  await assert.rejects(asUser(db, stranger, (tx) => checkout(tx, requestId)), { code: "42501" });
  const read = (tx) => tx.query("select code from public.pos_products order by code");
  assert.deepEqual((await asUser(db, stranger, read)).rows, []);
  assert.deepEqual((await asUser(db, clerk, read)).rows.map(({ code }) => code), ["TEST-KG", "TEST-UNIT"]);
  await assert.rejects(asUser(db, clerk, (tx) => tx.exec(
    "update public.pos_products set price_cents = 1",
  )), { code: "42501" });
  await assert.rejects(asUser(db, clerk, (tx) => tx.query("select id from pos_private.sales")), { code: "42501" });
});

test("Postgres coincide con paymentLogic en descuentos, recargos y pagos combinados", async (t) => {
  const db = await openDatabase(t);
  const cases = [
    [3999999, "cash"], [4000000, "cash"], [4000005, "transfer"],
    [10005, "credit"], [4000015, "cash", "credit", 4000005],
    [4000000, "cash", "transfer", 1999995], [4000010, "debit", "cash", 11],
  ];
  for (const [subtotalCents, firstMethod, secondMethod, firstAmountCents] of cases) {
    const plan = secondMethod
      ? buildCombinedPaymentPlan({ subtotalCents, firstMethod, secondMethod, firstAmountCents })
      : buildSinglePaymentPlan({ subtotalCents, method: firstMethod });
    const { rows } = await db.query(`
      select method, base_cents::int, adjustment_cents::int
      from pos_private.payment_plan($1, $2, $3, $4) order by method
    `, [subtotalCents, firstMethod, secondMethod ?? null, firstAmountCents ?? null]);
    assert.deepEqual(rows, plan.payments.map((p) => ({
      method: p.method, base_cents: p.baseAmountCents, adjustment_cents: p.adjustmentCents,
    })).sort((a, b) => a.method.localeCompare(b.method)));
  }
});

test("el mismo ticket confirmado dos veces y reintentado conserva una sola venta", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  const confirm = () => asUser(db, clerk, (tx) => checkout(tx, id, order, 4000015, "cash", null, null, 3650000));
  const [first, second] = await Promise.all([confirm(), confirm()]);
  assert.deepEqual(second, first);
  assert.deepEqual(await confirm(), first);
  assert.deepEqual(first, { id: first.id, total_cents: 3600013, change_cents: 49987 });
  await assert.rejects(asUser(db, clerk, (tx) => checkout(tx, id)), { code: "23505" });
  assert.deepEqual(await counts(db), { sales: 1, items: 2, payments: 1, movements: 1, stock: 0 });
});

test("stock insuficiente exige la existencia vista y el combinado no registra vuelto", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  const buy = (items, cash = null) => asUser(db, clerk, (tx) =>
    checkout(tx, id, items, 8000010, "cash", "credit", 4000005, cash));
  await assert.rejects(buy([item(unit, 2000, 4000005)]), { code: "P1002" });
  await assert.rejects(buy([item(unit, 2000, 4000004, 1000)]), { code: "P1001" });
  await assert.rejects(buy([item(unit, 2000, 4000005, 1000)], 500), { code: "22023" });
  const confirmed = await buy([item(unit, 2000, 4000005, 1000)]);
  assert.equal(confirmed.total_cents, 8000010);
  assert.equal(confirmed.change_cents, null);
  await assert.rejects(asUser(db, clerk, (tx) => checkout(
    tx, crypto.randomUUID(), [item(unit, 2000, 4000005, 1000)], 8000010,
  )), { code: "P1002" });
  assert.deepEqual(await counts(db), { sales: 1, items: 1, payments: 2, movements: 1, stock: -1000 });
});

test("un fallo después de actualizar stock revierte todos los registros y habilita el reintento", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  const confirm = () => asUser(db, clerk, (tx) => checkout(tx, id));
  await db.exec(`
    create function pos_private.fail_test_movement() returns trigger language plpgsql as
      $$ begin raise exception 'TEST-ROLLBACK'; end; $$;
    create trigger test_failure after insert on pos_private.stock_movements
      for each row execute function pos_private.fail_test_movement();
  `);
  await assert.rejects(confirm(), /TEST-ROLLBACK/);
  assert.deepEqual(await counts(db), { sales: 0, items: 0, payments: 0, movements: 0, stock: 1000 });
  await db.exec("drop trigger test_failure on pos_private.stock_movements");
  await confirm();
  assert.deepEqual(await counts(db), { sales: 1, items: 2, payments: 1, movements: 1, stock: 0 });
});

const productForm = {
  code: "TEST-UNIT", name: "TEST-Queso editado", unit_type: "unit", price_cents: 4000005,
  controls_stock: true, active: true,
};

async function saveRecord(tx, entity, id, revision, form) {
  const { rows } = await tx.query(`select public.pos_save_test_${entity}($1, $2, $3) as record`,
    [id, revision, JSON.stringify(form)]);
  return rows[0].record;
}

test("gestión de catálogo exige permiso y la edición conserva el stock de Caja", async (t) => {
  const db = await openDatabase(t);
  const update = (form, revision = 0) => asUser(db, manager, (tx) => saveRecord(tx, "product", unit, revision, form));
  await assert.rejects(asUser(db, clerk, (tx) => tx.query("select public.pos_test_catalog()")), { code: "42501" });
  await assert.rejects(asUser(db, clerk, (tx) => saveRecord(tx, "product", unit, 0, productForm)), { code: "42501" });
  await assert.rejects(update({ ...productForm, controls_stock: false }), { code: "P1004" });
  await asUser(db, clerk, (tx) => checkout(tx, crypto.randomUUID()));
  const saved = await update({ ...productForm, stock_milli: 123000, average_cost_micros: 380000000, gain_basis_points: 2500 });
  assert.equal(saved.stock_milli, 0);
  assert.equal(saved.price_cents, 47500);
  assert.equal(saved.last_purchase_cost_micros, 380000000);
  await assert.rejects(update(productForm), { code: "P1003" });
  const again = await update({ ...productForm, controls_stock: false, active: false, average_cost_micros: 900000000, gain_basis_points: 1500 }, 1);
  assert.equal(again.stock_milli, null);
  assert.equal(again.price_cents, 43700);
  const { rows } = await asUser(db, clerk, (tx) => tx.query("select code from public.pos_products"));
  assert.deepEqual(rows.map(({ code }) => code), ["TEST-KG"]);
});

test("un código interno libre conserva los ceros y funciona en los módulos de prueba", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  const form = { ...productForm, code: " 0007 ", name: "TEST-Producto con código libre", category: "Almacén" };
  const create = (target, fields) => asUser(db, manager, (tx) => saveRecord(tx, "product", target, null, fields));
  await assert.rejects(create(id, { ...form, code: " " }), { code: "22023" });
  const saved = await create(id, { ...form, is_test: false });
  assert.equal(saved.code, "0007");
  assert.equal(saved.category, "Almacén");
  assert.equal(saved.is_test, true);
  await assert.rejects(create(crypto.randomUUID(), { ...form, code: "0007" }), { code: "23505" });
  const products = await asUser(db, manager, async (tx) =>
    (await tx.query("select public.pos_test_catalog() as catalog")).rows[0].catalog.products);
  assert.ok(products.some((product) => product.id === id && product.code === "0007"));
  const visible = await asUser(db, clerk, (tx) => tx.query("select code from public.pos_products where id = $1", [id]));
  assert.deepEqual(visible.rows, [{ code: "0007" }]);

  const supplier = crypto.randomUUID();
  await asUser(db, manager, (tx) => saveRecord(tx, "supplier", supplier, null, { name: "TEST-Proveedor", active: true }));
  await asUser(db, manager, (tx) => confirmPurchase(tx, crypto.randomUUID(), supplier, purchaseDocument,
    [{ product_id: id, quantity_milli: 1000, invoice_cost_micros: 2000000, discount_cents: 0, gain_basis_points: 0 }], 200));
  await asUser(db, manager, (tx) => adjustStock(tx, crypto.randomUUID(), id, 1000, "TEST-Recuento", "correction_in"));
  const [{ price_cents, revision }] = (await db.query("select price_cents, revision from public.pos_products where id = $1", [id])).rows;
  const receipt = await asUser(db, clerk, (tx) => checkout(tx, crypto.randomUUID(), [item(id, 1000, price_cents)], price_cents));
  const edited = await asUser(db, manager, (tx) => saveRecord(tx, "product", id, revision, { ...form, code: "AB-12" }));
  assert.equal(edited.code, "AB-12");
  assert.equal(edited.is_test, true);
  const [sale] = await asUser(db, clerk, async (tx) =>
    (await tx.query("select public.pos_test_sale_history($1) as sales", [receipt.id])).rows[0].sales);
  assert.equal(sale.items[0].code, "0007");
});

test("el PLU migra del código anterior y se puede editar por separado con permiso de gestión", async (t) => {
  const id = crypto.randomUUID();
  const db = await openDatabase(t, async (connection, filename) => {
    if (!filename.endsWith("_pos_scale_plu.sql")) return;
    await connection.query(`
      insert into public.pos_products (id, code, name, unit_type, price_cents, is_test)
      values ($1, 'TEST-PLU-99981', 'TEST-Balanza anterior', 'kg', 90000, true)
    `, [id]);
  });
  const form = { ...productForm, code: "TEST-NUEVO", unit_type: "kg" };
  const lookup = () => asUser(db, clerk, async (tx) => (await tx.query(
    "select code, scale_plu from public.pos_products where id = $1", [id])).rows[0]);
  const save = (target, revision, data) => asUser(db, manager, (tx) => saveRecord(tx, "product", target, revision, data));
  assert.deepEqual(await lookup(), { code: "TEST-PLU-99981", scale_plu: "99981" });
  await assert.rejects(asUser(db, clerk, (tx) => saveRecord(tx, "product", id, 0, form)), { code: "42501" });
  assert.equal((await save(id, 0, form)).scale_plu, "99981");
  assert.deepEqual(await lookup(), { code: "TEST-NUEVO", scale_plu: "99981" });
  await assert.rejects(save(crypto.randomUUID(), null, { ...form, code: "TEST-OTRO", scale_plu: "99981" }), { code: "P1006" });
  await assert.rejects(save(id, 1, { ...form, unit_type: "unit", scale_plu: "17" }), { code: "P1005" });
  await assert.rejects(save(id, 1, { ...form, scale_plu: "0" }), { code: "P1005" });
  assert.equal((await save(id, 1, { ...form, scale_plu: "17" })).scale_plu, "00017");
  const cleared = await save(id, 2, { ...form, code: "TEST-PLU-99981", scale_plu: null });
  assert.equal(cleared.scale_plu, null);
  assert.throws(() => scaleProduct([cleared], "99981"), /No hay un producto por kilo/);
});

test("proveedores de prueba guardan campos opcionales, detectan CUIT duplicado y pueden desactivarse", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  const form = { name: "TEST-Proveedor", legal_name: "TEST-Sociedad", cuit: "20-11111111-2", email: "ventas@example.test", active: true };
  const save = (target, revision, fields) => asUser(db, manager, (tx) => saveRecord(tx, "supplier", target, revision, fields));
  await assert.rejects(save(id, null, { ...form, name: "Sin prefijo" }), { code: "22023" });
  assert.equal((await save(id, null, form)).cuit, "20111111112");
  await assert.rejects(save(crypto.randomUUID(), null, form), { code: "23505" });
  assert.equal((await save(id, 0, { ...form, active: false })).active, false);
  const { rows } = await asUser(db, manager, (tx) => tx.query("select public.pos_test_catalog() as catalog"));
  assert.equal(rows[0].catalog.suppliers[0].legal_name, "TEST-Sociedad");
  assert.equal(rows[0].catalog.suppliers[0].active, false);
  // Managers see every product, including the non-test one, to prepare the catalog from the web.
  assert.equal(rows[0].catalog.products.length, 3);
});

const purchaseDocument = { type: "delivery_note", reference: "TEST-Compra   modelo", date: "2026-11-27" };
const purchaseItems = [
  { product_id: unit, quantity_milli: 2000, invoice_cost_micros: 9005000, discount_cents: 201, gain_basis_points: 2500 },
  { product_id: weight, quantity_milli: 500, invoice_cost_micros: 12010000, discount_cents: 0, gain_basis_points: 1000 },
];

async function confirmPurchase(tx, requestId, supplier, document = purchaseDocument, items = purchaseItems, total = 2201, declared = null) {
  const { rows } = await tx.query("select public.pos_confirm_test_purchase($1, $2, $3, $4, $5, $6) as purchase",
    [requestId, supplier, JSON.stringify(document), JSON.stringify(items), total, declared]);
  return rows[0].purchase;
}

async function testSupplier(db) {
  const id = crypto.randomUUID();
  await asUser(db, manager, (tx) => saveRecord(tx, "supplier", id, null, { name: "TEST-Proveedor compras", active: true }));
  return id;
}

test("restaurar una copia aislada conserva el catálogo, los movimientos y los permisos", async (t) => {
  const db = await openDatabase(t);
  const supplier = await testSupplier(db);
  const saleId = crypto.randomUUID();
  const purchaseId = crypto.randomUUID();
  const sell = (connection) => asUser(connection, clerk, (tx) => checkout(tx, saleId));
  const buy = (connection) => asUser(connection, manager, (tx) => confirmPurchase(tx, purchaseId, supplier));
  const sale = await sell(db);
  const purchase = await buy(db);
  const before = await counts(db);

  const archive = await db.dumpDataDir("gzip");
  const restored = await PGlite.create({ loadDataDir: archive });
  t.after(() => restored.close());
  assert.deepEqual(await counts(restored), before);
  assert.deepEqual(await sell(restored), sale);
  assert.deepEqual(await buy(restored), purchase);
  assert.deepEqual(await counts(restored), before);

  const { rows: [data] } = await asUser(restored, manager, (tx) => tx.query(`
    select public.pos_test_catalog() as catalog, public.pos_test_stock_history(null) as movements,
      public.pos_test_suppliers_with_purchase_totals() as suppliers
  `));
  assert.equal(data.catalog.products.find(({ id }) => id === unit).stock_milli, before.stock);
  assert.ok(data.movements.some(({ source_id }) => source_id === purchase.id));
  assert.ok(data.movements.some(({ source_id }) => source_id === sale.id));
  assert.equal(data.suppliers.find(({ id }) => id === supplier).purchase_count, 1);
  await assert.rejects(asUser(restored, clerk, (tx) => tx.query("select public.pos_test_catalog()")), { code: "42501" });
  await assert.rejects(asUser(restored, stranger, (tx) => tx.query("select * from public.pos_products"), "anon"), { code: "42501" });
});

test("Mostrador conserva una sola compra y dos ventas al conciliar Caja, Stock y Proveedores", async (t) => {
  const db = await openDatabase(t);
  const supplier = await testSupplier(db);
  await db.query("update public.pos_products set stock_milli = 2000 where id = $1", [unit]);
  await db.query("update public.pos_products set stock_milli = 750 where id = $1", [weight]);

  const purchaseId = crypto.randomUUID();
  const receive = () => asUser(db, manager, (tx) => confirmPurchase(tx, purchaseId, supplier,
    { ...purchaseDocument, reference: "TEST-MOSTRADOR" }, [
      { ...purchaseItems[0], quantity_milli: 3000, invoice_cost_micros: 800000000, discount_cents: 30000 },
      { ...purchaseItems[1], quantity_milli: 1250, invoice_cost_micros: 2000000000, gain_basis_points: 5000 },
    ], 460000, 460000));
  const received = await receive();
  assert.deepEqual(await receive(), received);
  assert.equal(received.total_cents, 460000);

  const cashId = crypto.randomUUID();
  const splitId = crypto.randomUUID();
  const cashSale = () => asUser(db, clerk, (tx) =>
    checkout(tx, cashId, [item(unit, 1000, 87500)], 87500, "cash", null, null, 100000));
  const splitSale = () => asUser(db, clerk, (tx) =>
    checkout(tx, splitId, [item(unit, 1000, 87500), item(weight, 500, 300000)], 237500, "cash", "transfer", 100000));
  const cashReceipt = await cashSale();
  assert.equal(cashReceipt.change_cents, 12500);
  assert.deepEqual(await cashSale(), cashReceipt);
  const splitReceipt = await splitSale();
  assert.equal(splitReceipt.total_cents, 237500);
  assert.equal(splitReceipt.change_cents, null);
  assert.deepEqual(await splitSale(), splitReceipt);
  assert.deepEqual(await counts(db), { sales: 2, items: 3, payments: 3, movements: 3, stock: 3000 });

  const { rows: payments } = await db.query(`
    select method, payable_cents::int from pos_private.sale_payments where sale_id = $1 order by method
  `, [splitReceipt.id]);
  assert.deepEqual(payments, [{ method: "cash", payable_cents: 100000 }, { method: "transfer", payable_cents: 137500 }]);
  const { rows: [catalog] } = await asUser(db, clerk, (tx) => tx.query(`
    select stock_milli::int, price_cents::int from public.pos_products where id = $1
  `, [weight]));
  assert.deepEqual(catalog, { stock_milli: 1500, price_cents: 300000 });
  const { rows: [result] } = await asUser(db, manager, (tx) => tx.query(`
    select public.pos_test_suppliers_with_purchase_totals() as suppliers, public.pos_test_stock_history(null) as movements
  `));
  assert.equal(result.suppliers[0].purchase_count, 1);
  assert.equal(result.suppliers[0].purchase_total_cents, "460000");
  assert.deepEqual(result.movements.filter((row) => row.source === "purchase")
    .map((row) => row.quantity_milli).sort((a, b) => a - b), [1250, 3000]);
  assert.equal(result.movements.length, 5);
});

test("una etiqueta de balanza usa el precio actualizado por Compras y descuenta los gramos una sola vez", async (t) => {
  const db = await openDatabase(t);
  const supplier = await testSupplier(db);
  const productId = crypto.randomUUID();
  await asUser(db, manager, (tx) => saveRecord(tx, "product", productId, null, {
    code: "TEST-BALANZA", scale_plu: "99983", name: "TEST-Producto de balanza", unit_type: "kg",
    price_cents: 90000, controls_stock: true, active: true,
  }));
  const purchaseId = crypto.randomUUID();
  const receive = () => asUser(db, manager, (tx) => confirmPurchase(tx, purchaseId, supplier,
    { ...purchaseDocument, reference: "TEST-BALANZA-STOCK" }, [{
      product_id: productId, quantity_milli: 2000, invoice_cost_micros: 1000000000,
      discount_cents: 0, gain_basis_points: 2000,
    }], 200000, 200000));
  const purchase = await receive();
  assert.deepEqual(await receive(), purchase);

  const catalog = () => asUser(db, clerk, (tx) => tx.query(`
    select id, code, unit_type, scale_plu, price_cents::int, stock_milli::int from public.pos_products where id = $1
  `, [productId]));
  const label = readScaleLabel("2999830003603");
  const product = scaleProduct((await catalog()).rows, label.plu);
  assert.equal(product.price_cents, 120000);
  assert.equal(product.stock_milli, 2000);
  const weightText = inferScaleQuantity(product, label.amountCents);
  assert.equal(weightText, "0,300");
  const line = ticketItem(product, scaleTicketQuantity(product, weightText, label.amountCents));
  assert.equal(line.insufficient, false);
  const plan = buildSinglePaymentPlan({ subtotalCents: line.subtotal, method: "cash" });
  const request = checkoutRequest(crypto.randomUUID(), [line], plan, false, "", 1);
  const confirm = () => asUser(db, clerk, async (tx) => {
    const { rows } = await tx.query(
      "select public.pos_checkout_test_sale_for_owner($1, $2, $3, $4, $5, $6, $7, $8, $9::smallint) as receipt",
      [request.p_request_id, JSON.stringify(request.p_items), request.p_subtotal_cents, request.p_first_method,
        request.p_second_method, request.p_first_base_cents, request.p_cash_received_cents,
        request.p_reference, request.p_owner_slot]);
    return rows[0].receipt;
  });
  const receipt = await confirm();
  assert.equal(receipt.total_cents, 36000);
  assert.deepEqual(await confirm(), receipt);
  assert.equal((await catalog()).rows[0].stock_milli, 1700);

  const { rows: [{ movements }] } = await asUser(db, manager, (tx) =>
    tx.query("select public.pos_test_stock_history($1) as movements", [productId]));
  assert.equal(movements.length, 2);
  const [entry, exit] = ["purchase", "sale"].map((source) => movements.find((row) => row.source === source));
  assert.deepEqual({ id: entry.source_id, before: entry.before_milli, after: entry.after_milli },
    { id: purchase.id, before: 0, after: 2000 });
  assert.deepEqual({ id: exit.source_id, before: exit.before_milli, after: exit.after_milli },
    { id: receipt.id, before: 2000, after: 1700 });
  assert.deepEqual(await counts(db), { sales: 1, items: 1, payments: 1, movements: 1, stock: 1000 });
});

test("compra atómica verifica comprobante, idempotencia y precio desde el último costo efectivo", async (t) => {
  const db = await openDatabase(t);
  const supplier = await testSupplier(db);
  await db.query("update public.pos_products set average_cost_micros = 3000000 where id = $1", [unit]);
  const id = crypto.randomUUID();
  const submit = (request, document = purchaseDocument) => asUser(db, manager, (tx) =>
    confirmPurchase(tx, request, supplier, document, purchaseItems, 2201, 2201));
  await assert.rejects(asUser(db, clerk, (tx) => confirmPurchase(tx, id, supplier)), { code: "42501" });
  const first = await submit(id);
  assert.deepEqual(await submit(id), first);
  await assert.rejects(submit(id, { ...purchaseDocument, reference: "TEST-Otro" }), { code: "23505" });
  await assert.rejects(submit(crypto.randomUUID(), { ...purchaseDocument, reference: " test-compra modelo " }), { code: "P1101" });
  const { rows } = await db.query(`
    select code, stock_milli::int, average_cost_micros::int, last_purchase_cost_micros::int, price_cents::int
    from public.pos_products where id in ($1, $2) order by id
  `, [unit, weight]);
  assert.deepEqual(rows, [
    { code: "TEST-UNIT", stock_milli: 3000, average_cost_micros: 6333333, last_purchase_cost_micros: 8000000, price_cents: 1000 },
    { code: "TEST-KG", stock_milli: null, average_cost_micros: 0, last_purchase_cost_micros: 12020000, price_cents: 1322 },
  ]);
  const history = await asUser(db, manager, (tx) => tx.query("select public.pos_test_purchases() as history"));
  assert.equal(history.rows[0].history.length, 1);
  assert.equal(history.rows[0].history[0].items.length, 2);
  assert.equal((await db.query("select count(*)::int as count from pos_private.purchase_stock_movements")).rows[0].count, 1);
});

test("una compra inválida o un fallo al escribir el movimiento restaura costo, precio y stock", async (t) => {
  const db = await openDatabase(t);
  const supplier = await testSupplier(db);
  const id = crypto.randomUUID();
  const submit = (items = purchaseItems, total = 2201, declared = null, document = purchaseDocument) =>
    asUser(db, manager, (tx) => confirmPurchase(tx, id, supplier, document, items, total, declared));
  await assert.rejects(submit([purchaseItems[0], purchaseItems[0]], 3200), { code: "22023" });
  await assert.rejects(submit(purchaseItems, 2202), { code: "22023" });
  await assert.rejects(submit(purchaseItems, 2201, 2202), { code: "22023" });
  await assert.rejects(submit(purchaseItems, 2201, null, { ...purchaseDocument, date: "2026-02-30" }), { code: "22008" });
  await db.exec(`
    create function pos_private.fail_purchase_movement() returns trigger language plpgsql as
      $$ begin raise exception 'TEST-PURCHASE-ROLLBACK'; end; $$;
    create trigger test_purchase_failure after insert on pos_private.purchase_stock_movements
      for each row execute function pos_private.fail_purchase_movement();
  `);
  await assert.rejects(submit(), /TEST-PURCHASE-ROLLBACK/);
  const { rows } = await db.query(`
    select (select count(*)::int from pos_private.purchases) as purchases,
           (select count(*)::int from pos_private.purchase_items) as items,
           (select count(*)::int from pos_private.purchase_stock_movements) as movements,
           stock_milli::int, price_cents::int, last_purchase_cost_micros from public.pos_products where id = $1
  `, [unit]);
  assert.deepEqual(rows[0], {
    purchases: 0, items: 0, movements: 0, stock_milli: 1000, price_cents: 4000005, last_purchase_cost_micros: null,
  });
  await db.exec("drop trigger test_purchase_failure on pos_private.purchase_stock_movements");
  assert.equal((await submit()).total_cents, 2201);
});

test("el historial filtra por proveedor antes del límite y conserva las compras tras inactivarlo", async (t) => {
  const db = await openDatabase(t);
  const supplier = await testSupplier(db);
  const otherSupplier = await testSupplier(db);
  await asUser(db, manager, (tx) => confirmPurchase(tx, crypto.randomUUID(), supplier));
  await db.query(`
    insert into pos_private.purchases
      (operator_id, request_id, request_body, supplier_id, supplier_name, document_type,
       document_identity, document_date, total_cents, created_at)
    select $1, gen_random_uuid(), '{}', $2, 'TEST-Otro proveedor', 'delivery_note',
    'TEST-REM-' || n, current_date, 9007199254740991, now() + make_interval(secs => n)
    from generate_series(1, 31) n
  `, [manager, otherSupplier]);
  await asUser(db, manager, (tx) => saveRecord(tx, "supplier", supplier, 0, { name: "TEST-Proveedor inactivo", active: false }));

  const history = (actor, id) => asUser(db, actor, async (tx) =>
    (await tx.query("select public.pos_test_purchases($1) as history", [id])).rows[0].history);
  await assert.rejects(history(clerk, supplier), { code: "42501" });
  const filtered = await history(manager, supplier);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].supplier_name, "TEST-Proveedor compras");
  assert.equal(filtered[0].items.length, 2);
  const general = await history(manager, null);
  assert.equal(general.length, 30);
  assert.equal(general[0].document_identity, "TEST-REM-31");
  assert.deepEqual(general, await history(manager, otherSupplier));
  assert.deepEqual(await history(manager, crypto.randomUUID()), []);

  const emptySupplier = await testSupplier(db);
  await asUser(db, manager, (tx) => tx.query("select public.pos_save_test_purchase_draft($1, null, $2)", [
    crypto.randomUUID(), JSON.stringify({ document: { supplierId: emptySupplier }, lines: [{ productId: unit, quantity: "2" }] }),
  ]));
  const totals = (actor, role) => asUser(db, actor, async (tx) =>
    (await tx.query("select public.pos_test_suppliers_with_purchase_totals() as suppliers")).rows[0].suppliers, role);
  await assert.rejects(totals("", "anon"), { code: "42501" });
  await assert.rejects(totals(clerk), { code: "42501" });
  await assert.rejects(totals(stranger), { code: "42501" });
  const byId = Object.fromEntries((await totals(manager)).map((record) => [record.id, record]));
  assert.equal(byId[supplier].active, false);
  assert.equal(byId[supplier].purchase_count, 1);
  assert.equal(byId[supplier].purchase_total_cents, "2201");
  assert.equal(byId[otherSupplier].purchase_count, 31);
  assert.equal(byId[otherSupplier].purchase_total_cents, String(31n * 9007199254740991n));
  assert.equal(byId[emptySupplier].purchase_count, 0);
  assert.equal(byId[emptySupplier].purchase_total_cents, "0");
});

test("un borrador de compra está aislado por cuenta y se consume en la misma transacción que el stock", async (t) => {
  const db = await openDatabase(t);
  const supplier = await testSupplier(db);
  const id = crypto.randomUUID();
  const request = crypto.randomUUID();
  const form = { document: { supplierId: supplier }, lines: [{ productId: unit, quantity: "2" }] };
  const save = (actor, draftId, revision, fields = form) => asUser(db, actor, async (tx) => (await tx.query(
    "select public.pos_save_test_purchase_draft($1, $2, $3) as draft", [draftId, revision, JSON.stringify(fields)],
  )).rows[0].draft);
  const drafts = (actor) => asUser(db, actor, async (tx) =>
    (await tx.query("select public.pos_test_purchase_drafts() as drafts")).rows[0].drafts);
  const confirm = (draftId, revision, requestId = request) => asUser(db, manager, async (tx) => (await tx.query(
    "select public.pos_confirm_test_purchase_draft($1, $2, $3, $4, $5, $6, 2201, null, null) as purchase",
    [draftId, revision, requestId, supplier, JSON.stringify(purchaseDocument), JSON.stringify(purchaseItems)],
  )).rows[0].purchase);
  const inventory = () => counts(db).then(({ stock }) => stock);
  await assert.rejects(save(clerk, id, null), { code: "42501" });
  await db.query("update pos_private.staff set can_manage = true where user_id = $1", [clerk]);
  await assert.rejects(save(manager, id, null, { ...form, lines: {} }), { code: "22023" });
  const draft = await save(manager, id, null);
  assert.deepEqual(await save(manager, id, null), draft);
  assert.deepEqual(await drafts(manager), [draft]);
  assert.deepEqual(await drafts(clerk), []);
  assert.equal(await inventory(), 1000);
  const edited = await save(manager, id, draft.revision, { ...form, document: { ...form.document, note: "TEST-Edición" } });
  assert.notEqual(edited.revision, draft.revision);
  await assert.rejects(save(manager, id, draft.revision), { code: "P1301" });
  await assert.rejects(confirm(id, draft.revision), { code: "P1301" });
  await db.exec(`
    create function pos_private.fail_draft_finish() returns trigger language plpgsql as
      $$ begin raise exception 'TEST-DRAFT-ROLLBACK'; end; $$;
    create trigger test_draft_finish after delete on pos_private.purchase_drafts
      for each row execute function pos_private.fail_draft_finish();
  `);
  await assert.rejects(confirm(id, edited.revision), /TEST-DRAFT-ROLLBACK/);
  assert.equal(await inventory(), 1000);
  assert.deepEqual(await drafts(manager), [edited]);
  assert.equal((await db.query("select count(*)::int as count from pos_private.purchases")).rows[0].count, 0);

  await db.exec("drop trigger test_draft_finish on pos_private.purchase_drafts");
  const receipt = await confirm(id, edited.revision);
  assert.equal(receipt.total_cents, 2201);
  assert.deepEqual(await drafts(manager), []);
  assert.deepEqual(await confirm(id, edited.revision), receipt);
  assert.equal(await inventory(), 3000);
  await assert.rejects(save(manager, id, null), { code: "P1301" });
  const other = await save(manager, crypto.randomUUID(), null);
  await assert.rejects(confirm(other.id, other.revision), { code: "P1301" });
  assert.deepEqual(await drafts(manager), [other]);
});

async function adjustStock(tx, requestId, product = unit, quantity = -1000, reason = "TEST-Recuento", type = "correction_out") {
  const { rows } = await tx.query("select public.pos_adjust_test_stock($1, $2, $3, $4, $5) as adjustment",
    [requestId, product, quantity, reason, type]);
  return rows[0].adjustment;
}

test("Stock combina movimientos de Caja, Compras y ajustes con permisos de gestión", async (t) => {
  const db = await openDatabase(t);
  const supplier = await testSupplier(db);
  const id = crypto.randomUUID();
  const submit = (...args) => asUser(db, manager, (tx) => adjustStock(tx, id, ...args));
  const history = (actor, product) => asUser(db, actor, async (tx) =>
    (await tx.query("select public.pos_test_stock_history($1) as history", [product])).rows[0].history);
  await assert.rejects(asUser(db, clerk, (tx) => adjustStock(tx, id)), { code: "42501" });
  await assert.rejects(history(clerk, null), { code: "42501" });
  await assert.rejects(submit(unit, 0), { code: "22023" });
  await assert.rejects(submit(unit, -1000, " "), { code: "22023" });
  await assert.rejects(submit(unit, -500), { code: "22023" });
  await assert.rejects(submit(unit, 1000), { code: "22023" });
  await assert.rejects(submit(weight, -500), { code: "P1201" });
  await asUser(db, clerk, (tx) => checkout(tx, crypto.randomUUID()));
  await asUser(db, manager, (tx) => confirmPurchase(tx, crypto.randomUUID(), supplier));
  const first = await submit();
  assert.equal(first.stock_milli, 1000);
  assert.deepEqual(await submit(unit, -1000, " TEST-Recuento "), first);
  await assert.rejects(submit(unit, -2000), { code: "23505" });
  const all = await history(manager, null);
  assert.equal(all.length, 3);
  const bySource = Object.fromEntries(all.map((row) => [row.source, [row.quantity_milli, row.before_milli, row.after_milli]]));
  assert.deepEqual(bySource, { sale: [-1000, 1000, 0], purchase: [2000, 0, 2000], adjustment: [-1000, 2000, 1000] });
  assert.equal(all.find((row) => row.source === "adjustment").reason, "TEST-Recuento");
  assert.equal(all.find((row) => row.source === "adjustment").adjustment_type, "correction_out");
  assert.deepEqual(await history(manager, unit), all);
  assert.deepEqual(await history(manager, weight), []);
  await assert.rejects(asUser(db, manager, (tx) => tx.query("select * from pos_private.stock_adjustments")), { code: "42501" });
});

test("un fallo en el historial de ajuste revierte la existencia y permite repetir la misma solicitud", async (t) => {
  const db = await openDatabase(t);
  const id = crypto.randomUUID();
  const submit = () => asUser(db, manager, (tx) => adjustStock(tx, id));
  await db.exec(`
    create function pos_private.fail_stock_adjustment() returns trigger language plpgsql as
      $$ begin raise exception 'TEST-STOCK-ROLLBACK'; end; $$;
    create trigger test_adjustment_failure after insert on pos_private.stock_adjustments
      for each row execute function pos_private.fail_stock_adjustment();
  `);
  await assert.rejects(submit(), /TEST-STOCK-ROLLBACK/);
  const state = async () => (await db.query(`
    select stock_milli::int, (select count(*)::int from pos_private.stock_adjustments) as movements
    from public.pos_products where id = $1
  `, [unit])).rows[0];
  assert.deepEqual(await state(), { stock_milli: 1000, movements: 0 });
  await db.exec("drop trigger test_adjustment_failure on pos_private.stock_adjustments");
  assert.equal((await submit()).stock_milli, 0);
  assert.deepEqual(await state(), { stock_milli: 0, movements: 1 });
});

test("El historial encuentra un solo cobro combinado reintentado y conserva sus datos originales", async (t) => {
  const db = await openDatabase(t);
  const request = crypto.randomUUID();
  const history = (actor, search = "", role) => asUser(db, actor, async (tx) =>
    (await tx.query("select public.pos_test_sale_history($1) as sales", [search])).rows[0].sales, role);
  const confirm = () => asUser(db, clerk, async (tx) =>
    (await tx.query("select public.pos_checkout_test_sale_for_owner($1, $2, 4000015, 'cash', 'debit', 500000, null, 'TEST-Pedido %_42', 2::smallint) as receipt",
      [request, JSON.stringify(order)])).rows[0].receipt);

  await assert.rejects(history("", "", "anon"), { code: "42501" });
  await assert.rejects(history(stranger), { code: "42501" });
  assert.deepEqual(await history(clerk), []);

  const receipt = await confirm();
  assert.deepEqual(await confirm(), receipt);
  assert.equal((await counts(db)).sales, 1);
  await db.query("update public.pos_products set name = 'TEST-Nombre nuevo', active = false where id = $1", [unit]);
  const rows = await history(clerk, "pedido %_");
  assert.equal(rows.length, 1);
  const [sale] = rows;
  assert.equal(sale.id, receipt.id);
  assert.equal(sale.sale_number, receipt.sale_number);
  assert.equal(sale.owner_slot, 2);
  assert.equal(sale.reference, "TEST-Pedido %_42");
  assert.equal(sale.total_cents, 4000015);
  assert.equal(sale.change_cents, null);
  assert.deepEqual(sale.payments, [{ method: "cash", payable_cents: 500000, refunded_cents: 0 }, { method: "debit", payable_cents: 3500015, refunded_cents: 0 }]);
  assert.ok(sale.items.some((line) => line.code === "TEST-UNIT" && line.name === "TEST-Queso por unidad" && line.quantity_milli === 1000));
  assert.deepEqual(await history(clerk, "#" + receipt.sale_number.padStart(4, "0")), rows);
  assert.deepEqual(await history(clerk, receipt.id), rows);
  assert.deepEqual(await history(clerk, "TEST-Pedido __"), []);
  assert.deepEqual(await history(manager), []);
  await assert.rejects(asUser(db, clerk, (tx) => tx.query("select * from pos_private.sales")), { code: "42501" });
});

test("El historial devuelve el cobro anterior aunque quede fuera de los 30 más recientes", async (t) => {
  const db = await openDatabase(t);
  const old = await asUser(db, clerk, (tx) => checkout(tx, crypto.randomUUID(),
    [item(weight, 500, 19)], 10));
  const getHistory = (search) => asUser(db, clerk, async (tx) =>
    (await tx.query("select public.pos_test_sale_history($1) as sales", [search])).rows[0].sales);
  const [first] = await getHistory("");
  assert.equal(first.id, old.id);
  assert.equal(first.owner_slot, null);

  await db.query(`
    with added as (
      insert into pos_private.sales (operator_id, request_id, request_body, subtotal_cents, total_cents, created_at)
      select $1, gen_random_uuid(), '{}', 10, 10, '2100-01-01T00:00:00Z'::timestamptz
      from generate_series(1, 31) returning id
    )
    insert into pos_private.sale_items (sale_id, product_id, code, name, unit_type, quantity_milli, price_cents, average_cost_micros, subtotal_cents, is_test)
    select id, $2, 'TEST-KG', 'TEST-Fiambre por peso', 'kg', 500, 19, 0, 10, true from added
  `, [clerk, weight]);
  const recent = await getHistory("");
  assert.equal(recent.length, 30);
  assert.ok(!recent.some((sale) => sale.id === old.id));
  assert.deepEqual(await getHistory(first.sale_number), [first]);
});
