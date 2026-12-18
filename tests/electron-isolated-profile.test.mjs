import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { applyIsolatedProfile, defaultIsolatedProfile, installIsolatedWindowGuards, isolatedIpcMain, ISOLATED_ENV, ISOLATED_PATH_ENV, ISOLATED_PREFIX, prepareIsolatedProfile, resolveIsolatedMode } from "../electron/testing/isolatedProfile.mjs";
import { closeDatabase, getDatabasePath, initializeDatabase } from "../electron/database/database.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { registerRepositoryIpcHandlers } from "../electron/ipcHandlers.mjs";
import { resolveRuntimeMode, seedTemporaryTestData } from "../electron/testing/temporaryMode.mjs";
import { createDesktopMasterDataSource } from "../src/data/masterDataSource.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pos-isolated-profile-test-"));
  t.after(() => { closeDatabase(); fs.rmSync(root, { recursive: true, force: true }); });
  const projectRoot = path.resolve(".");
  const normal = path.join(root, "normal-not-opened");
  const profilePath = defaultIsolatedProfile(projectRoot, root);
  const options = { profilePath, normalUserDataPath: normal, projectRoot, tempRoot: root };
  const app = () => ({ isPackaged: false, paths: { userData: normal }, getPath(name) { return this.paths[name]; },
    setPath(name, value) { this.paths[name] = value; }, setAppLogsPath(value) { this.paths.logs = value; } });
  return { root, projectRoot, normal, profilePath, options, app };
}

test("isolated activation is explicit, cannot mix with temporal mode, and is forbidden in packaged production", () => {
  const argv = ["electron", "electron/main.mjs", "--isolated-test-profile"];
  const env = { [ISOLATED_ENV]: "1" };
  assert.equal(resolveIsolatedMode({ argv: [], env: {} }), false);
  assert.equal(resolveIsolatedMode({ argv, env }), true);
  assert.equal(resolveRuntimeMode({ argv, env }).temporaryTestMode, false);
  for (const request of [{ argv, env: {} }, { argv: [], env }, { argv: [], env: { [ISOLATED_PATH_ENV]: "/tmp/x" } },
    { argv, env, isPackaged: true }, { argv: [...argv, "--temporary-test-mode"], env },
    { argv, env: { ...env, POS_FIAMBRERIA_TEMP_MODE: "1" } }]) assert.throws(() => resolveIsolatedMode(request));
});

test("response loss requires the validated isolated startup and cannot activate normally, temporarily or packaged", (t) => {
  const flag = "--drop-adjustment-response";
  for (const request of [
    { argv: [flag], env: {} },
    { argv: [flag], env: { [ISOLATED_ENV]: "1" } },
    { argv: [flag, "--temporary-test-mode"], env: { POS_FIAMBRERIA_TEMP_MODE: "1" } },
    { argv: [flag, "--isolated-test-profile"], env: { [ISOLATED_ENV]: "1" }, isPackaged: true },
  ]) assert.throws(() => resolveIsolatedMode(request));
  assert.equal(resolveIsolatedMode({ argv: [flag, "--isolated-test-profile"], env: { [ISOLATED_ENV]: "1" } }), true);
  const f = fixture(t);
  assert.throws(() => applyIsolatedProfile(f.app(), { projectRoot: f.projectRoot, tempRoot: f.root,
    env: { [ISOLATED_PATH_ENV]: path.resolve(f.root, "..", `${ISOLATED_PREFIX}unsafe`) } }));
  assert.equal(fs.existsSync(f.profilePath), false);
  assert.equal(fs.existsSync(f.normal), false);
  const main = fs.readFileSync("electron/main.mjs", "utf8");
  assert.ok(main.indexOf("applyIsolatedProfile(app") < main.indexOf("isolatedIpcMain(ipcMain, { dropAdjustmentResponse })"));
  const scripts = JSON.parse(fs.readFileSync("package.json", "utf8")).scripts;
  assert.equal(scripts["electron:preview:isolated:drop-adjustment-response"], `${scripts["electron:preview:isolated"]} ${flag}`);
  assert.doesNotMatch(scripts["electron:preview:isolated"], /--drop-adjustment-response/);
});

test("one response is lost only after SQLite commit; invalid requests do not consume it and normal reopen replays once", async (t) => {
  const f = fixture(t);
  const paths = prepareIsolatedProfile(f.options);
  let db = initializeDatabase({ userDataPath: paths.userDataPath });
  seedTemporaryTestData(db);
  const handlers = new Map();
  const ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  registerRepositoryIpcHandlers.userDataPath = paths.userDataPath;
  t.after(() => { registerRepositoryIpcHandlers.userDataPath = undefined; });
  registerRepositoryIpcHandlers(isolatedIpcMain(ipc, { dropAdjustmentResponse: true }), db, { trustedSender: () => true });
  const invoke = (payload) => handlers.get("repositories:stock:registerAdjustment")({}, payload);
  const payload = { id: "TEST-DROPPED-A", productId: "test-product-unit", quantity: 2, type: "correction_in", reason: "Prueba aislada", ownerName: "TEST-OWNER" };
  assert.equal((await invoke({ ...payload, quantity: 0 })).code, "VALIDATION_ERROR");
  assert.equal((await invoke({ ...payload, productId: "TEST-missing" })).code, "PRODUCT_NOT_FOUND");
  assert.equal(createRepositories(db).stockMovements.list().length, 0);
  const result = await invoke(payload);
  assert.deepEqual(result, { ok: false, code: "INTERNAL_ERROR", error: "No pudimos confirmar el ajuste. Reintentá con los mismos datos." });
  assert.doesNotMatch(JSON.stringify(result), /SQL|sqlite|stack|\/|\\/i);
  assert.equal(db.isTransaction, false);
  assert.equal(createRepositories(db).products.get(payload.productId).stock, 12);
  assert.equal(createRepositories(db).stockMovements.list().length, 1);
  assert.equal((await invoke(payload)).ok, true); // Same execution loses exactly one success.
  assert.equal((await invoke({ ...payload, id: "TEST-AFTER-DROP", quantity: 3 })).ok, true);
  closeDatabase();
  assert.deepEqual(prepareIsolatedProfile(f.options), paths);
  db = initializeDatabase({ userDataPath: paths.userDataPath });
  registerRepositoryIpcHandlers(isolatedIpcMain(ipc), db, { trustedSender: () => true });
  assert.equal((await invoke(payload)).ok, true);
  const repositories = createRepositories(db);
  assert.equal(repositories.products.get(payload.productId).stock, 15);
  assert.equal(repositories.stockMovements.list().filter((m) => m.id === payload.id).length, 1);
  assert.equal(repositories.stockMovements.list().length, 2);
});

test("profile and SQLite are exclusive, reusable and chosen before opening the database", (t) => {
  const f = fixture(t);
  const first = f.app();
  const paths = applyIsolatedProfile(first, { projectRoot: f.projectRoot, tempRoot: f.root, env: {} });
  assert.equal(first.paths.userData, f.profilePath);
  assert.equal(first.paths.sessionData, f.profilePath);
  assert.equal(first.paths.logs, path.join(f.profilePath, "logs"));
  assert.equal(paths.databasePath, path.join(f.profilePath, "data", "business.sqlite"));
  assert.equal(path.dirname(paths.userDataPath), fs.realpathSync.native(f.root));
  assert.equal(path.basename(paths.userDataPath).startsWith(ISOLATED_PREFIX), true);
  assert.notEqual(paths.databasePath, getDatabasePath(f.normal));
  assert.equal(fs.existsSync(f.normal), false);
  const second = f.app();
  assert.deepEqual(applyIsolatedProfile(second, { projectRoot: f.projectRoot, tempRoot: f.root, env: {} }), paths);
  assert.equal(fs.existsSync(paths.userDataPath), true);
  const packaged = f.app(); packaged.isPackaged = true;
  assert.throws(() => applyIsolatedProfile(packaged, { projectRoot: f.projectRoot, tempRoot: f.root, env: {} }), /producción/);
  assert.equal(packaged.paths.userData, f.normal);
});

test("unsafe paths and unmarked or foreign existing profiles are rejected without copying or deleting", (t) => {
  const f = fixture(t);
  for (const profilePath of ["relative", path.join(f.root, "wrong-prefix"), f.root,
    path.resolve(f.root, "..", `${ISOLATED_PREFIX}outside`), path.join(f.root, "nested", `${ISOLATED_PREFIX}nested`)]) {
    assert.throws(() => prepareIsolatedProfile({ ...f.options, profilePath }));
  }
  assert.throws(() => prepareIsolatedProfile({ ...f.options, normalUserDataPath: f.profilePath }), /perfil normal/);
  assert.throws(() => prepareIsolatedProfile({ ...f.options, normalUserDataPath: path.join(f.profilePath, "normal") }), /perfil normal/);
  fs.mkdirSync(f.profilePath);
  fs.writeFileSync(path.join(f.profilePath, "synthetic-not-to-delete.txt"), "TEST-existing-directory");
  assert.throws(() => prepareIsolatedProfile(f.options), /no pertenece/);
  assert.equal(fs.readFileSync(path.join(f.profilePath, "synthetic-not-to-delete.txt"), "utf8"), "TEST-existing-directory");
  fs.rmSync(f.profilePath, { recursive: true });
  prepareIsolatedProfile(f.options);
  const otherProject = path.join(f.root, "other-synthetic-project"); fs.mkdirSync(otherProject);
  assert.throws(() => prepareIsolatedProfile({ ...f.options, projectRoot: otherProject }), /no pertenece/);
});

test("symlinks, junctions, SQLite links and hard-linked files cannot reach another profile", (t) => {
  const f = fixture(t);
  prepareIsolatedProfile(f.options);
  const outside = path.join(f.root, "synthetic-outside"); fs.mkdirSync(outside);
  const source = path.join(outside, "TEST-file"); fs.writeFileSync(source, "TEST-data");
  fs.mkdirSync(path.join(f.profilePath, "data"));
  const link = getDatabasePath(f.profilePath);
  fs.linkSync(source, link);
  assert.throws(() => prepareIsolatedProfile(f.options), /enlaces/);
  fs.unlinkSync(link);
  try {
    fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => prepareIsolatedProfile(f.options), /enlaces/);
    fs.unlinkSync(link);
    const profileLink = path.join(f.root, `${ISOLATED_PREFIX}linked`);
    fs.symlinkSync(f.profilePath, profileLink, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => prepareIsolatedProfile({ ...f.options, profilePath: profileLink }), /enlace/);
  } catch (error) { if (error.code !== "EPERM") throw error; }
  assert.equal(fs.readFileSync(source, "utf8"), "TEST-data");
});

test("normal stock IPC persists across isolated SQLite openings and replay never resets stock", async (t) => {
  const f = fixture(t);
  const paths = prepareIsolatedProfile(f.options);
  let db = initializeDatabase({ userDataPath: paths.userDataPath });
  seedTemporaryTestData(db);
  const handlers = new Map();
  registerRepositoryIpcHandlers.userDataPath = paths.userDataPath;
  t.after(() => { registerRepositoryIpcHandlers.userDataPath = undefined; });
  const register = () => registerRepositoryIpcHandlers(isolatedIpcMain({ handle: (channel, handler) => handlers.set(channel, handler) }), db, { trustedSender: () => true });
  register();
  const payload = { id: "TEST-ISOLATED-A", productId: "test-product-unit", quantity: 2, type: "correction_in", reason: "Prueba aislada", ownerName: "TEST-OWNER" };
  const invoke = (channel, ...args) => handlers.get(channel)({}, ...args);
  const movement = invoke("repositories:stock:registerAdjustment", payload);
  assert.equal(movement.ok, true);
  assert.equal(movement.value.stockAfter, 12);
  closeDatabase();
  assert.equal(fs.existsSync(paths.databasePath), true);
  assert.deepEqual(prepareIsolatedProfile(f.options), paths);
  db = initializeDatabase({ userDataPath: paths.userDataPath });
  assert.equal(seedTemporaryTestData(db).seeded, false);
  register();
  assert.deepEqual(invoke("repositories:stock:registerAdjustment", payload), movement);
  assert.equal(invoke("repositories:products:get", payload.productId).stock, 12);
  assert.equal(createRepositories(db).stockMovements.list().length, 1);
  const previousWindow = globalThis.window;
  globalThis.window = { desktopAPI: { runtime: { isTemporaryTestMode: false, isIsolatedTestProfile: true },
    repositories: { products: { list: (query) => invoke("repositories:products:list", query) },
      suppliers: { list: (query) => invoke("repositories:suppliers:list", query) },
      purchases: { list: (query) => invoke("repositories:purchases:list", query) },
      stockMovements: { list: (query) => invoke("repositories:stockMovements:list", query) } },
    system: { getCustomerBackupStatus: () => invoke("system:getCustomerBackupStatus") } } };
  try {
    const source = createDesktopMasterDataSource();
    assert.equal(source.kind, "desktop");
    assert.equal((await source.bootstrap()).products.find((p) => p.id === payload.productId).stock, 12);
  } finally { if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow; }
  assert.equal(Object.values(db.prepare("PRAGMA integrity_check").get())[0], "ok");
  assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
  assert.equal(fs.existsSync(f.normal), false);
});

test("external IPC effects are blocked before any service, adapter, printer or import runs", () => {
  const handlers = new Map();
  const ipc = isolatedIpcMain({ handle: (channel, handler) => handlers.set(channel, handler) });
  const forbidden = () => assert.fail("External integration executed");
  for (const channel of ["fiscal:authorize", "fiscal:recover", "fiscal:print", "system:exportCustomerDiagnostics", "migration:importMasterData", "backups:restore"]) {
    ipc.handle(channel, forbidden);
    if (channel.startsWith("fiscal:")) assert.deepEqual(handlers.get(channel)({}, "TEST-id"), { ok: false, error: "Operación bloqueada en Perfil de prueba aislado." });
    else assert.throws(() => handlers.get(channel)({}, "TEST-id"), /Perfil de prueba aislado/);
  }
  const normal = () => "TEST-local";
  ipc.handle("repositories:stock:registerAdjustment", normal);
  assert.equal(handlers.get("repositories:stock:registerAdjustment"), normal);
});

test("isolated window permits local build assets only and blocks network, navigation, permissions and new windows", (t) => {
  const f = fixture(t);
  const renderer = path.join(f.root, "renderer"); fs.mkdirSync(renderer);
  const index = path.join(renderer, "index.html"); fs.writeFileSync(index, "TEST-HTML");
  let request, permission, check, popup, navigate;
  const window = { webContents: { session: {
    webRequest: { onBeforeRequest: (_filter, handler) => { request = handler; } },
    setPermissionRequestHandler: (handler) => { permission = handler; }, setPermissionCheckHandler: (handler) => { check = handler; },
  }, setWindowOpenHandler: (handler) => { popup = handler; }, on: (_event, handler) => { navigate = handler; } } };
  installIsolatedWindowGuards(window, renderer);
  for (const [url, cancel] of [[pathToFileURL(index).href, false], ["https://services.example.invalid", true],
    ["http://127.0.0.1:5173/", true], ["wss://services.example.invalid", true], [pathToFileURL(f.projectRoot).href, true]]) {
    request({ url }, (result) => assert.equal(result.cancel, cancel));
    let prevented = false; navigate({ preventDefault: () => { prevented = true; } }, url); assert.equal(prevented, cancel);
  }
  permission({}, "printing", (allowed) => assert.equal(allowed, false));
  assert.equal(check(), false);
  assert.deepEqual(popup(), { action: "deny" });
});

test("preload exposes only a boolean profile signal and startup keeps the normal renderer path", () => {
  let api;
  vm.runInNewContext(fs.readFileSync("electron/preload.cjs", "utf8"), {
    require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
      ipcRenderer: { sendSync: (channel) => channel === "runtime:getIsolatedTestProfile", invoke: () => {} } }),
  });
  assert.equal(api.runtime.isIsolatedTestProfile, true);
  assert.equal(api.runtime.isTemporaryTestMode, false);
  assert.equal(api.runtime.dropsAdjustmentResponse, false);
  assert.deepEqual(Object.keys(api.runtime).sort(), ["dropsAdjustmentResponse", "isIsolatedTestProfile", "isTemporaryTestMode", "supportMode"]);
  assert.doesNotMatch(fs.readFileSync("electron/preload.cjs", "utf8"), /userDataPath|databasePath/);
  const main = fs.readFileSync("electron/main.mjs", "utf8");
  assert.ok(main.indexOf("applyIsolatedProfile(app") < main.indexOf("initializeDatabase({"));
  assert.match(main, /!isolatedTestProfile && process.env.VITE_DEV_SERVER_URL/);
  assert.match(main, /if \(!temporaryTestMode \|\|/); // Persistent profile cannot enter temporary cleanup.
  assert.match(fs.readFileSync("src/App.jsx", "utf8"), /Perfil de prueba aislado/);
});
