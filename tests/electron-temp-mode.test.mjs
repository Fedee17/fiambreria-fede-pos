import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDatabase, getDatabasePath, initializeDatabase } from "../electron/database/database.mjs";
import { SCHEMA_VERSION } from "../electron/database/migrations.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { createBackupService } from "../electron/services/backupService.mjs";
import {
  applyTemporaryUserDataPath,
  assertExternalEffectAllowed,
  assertSafeTemporaryUserDataPath,
  createTemporaryUserDataPath,
  removeTemporarySessionDirectory,
  resolveRuntimeMode,
  seedTemporaryTestData,
  TEMP_MODE_ENV,
  TEMP_SESSION_PREFIX,
} from "../electron/testing/temporaryMode.mjs";

function makeRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pos-temp-mode-test-"));
}

function cleanup(target) {
  closeDatabase();
  fs.rmSync(target, { recursive: true, force: true });
}

test("runtime mode keeps normal and support runs on the regular userData path", () => {
  assert.deepEqual(resolveRuntimeMode({ argv: ["electron", "electron/main.mjs"], env: {} }), {
    supportMode: false,
    temporaryTestMode: false,
  });
  assert.deepEqual(resolveRuntimeMode({ argv: ["electron", "electron/main.mjs", "--support-mode"], env: {} }), {
    supportMode: true,
    temporaryTestMode: false,
  });
  assert.equal(resolveRuntimeMode({ argv: ["electron", "electron/main.mjs", "--temporary-test-mode"], env: {} }).temporaryTestMode, false);
});

test("temporary userData is explicit, inside system temp and separated from real paths", () => {
  const normalUserDataPath = path.join(os.tmpdir(), "prototipo-caja-fiambreria-normal");
  const tempUserDataPath = createTemporaryUserDataPath({ normalUserDataPath, env: { [TEMP_MODE_ENV]: "1" } });
  try {
    const verified = assertSafeTemporaryUserDataPath({ tempUserDataPath, normalUserDataPath });
    assert.ok(verified.tempUserDataPath.startsWith(fs.realpathSync.native(os.tmpdir())));
    assert.notEqual(verified.tempUserDataPath, verified.normalUserDataPath);
    assert.notEqual(verified.tempDatabasePath, verified.normalDatabasePath);
    assert.notEqual(verified.tempBackupDir, verified.normalBackupDir);
    assert.equal(path.basename(verified.tempUserDataPath).startsWith(TEMP_SESSION_PREFIX), true);
  } finally {
    fs.rmSync(tempUserDataPath, { recursive: true, force: true });
  }
});

test("temporary path guard rejects real, outside and symlink paths", () => {
  const root = makeRoot();
  const normal = path.join(root, "normal");
  const outside = path.resolve(root, "..", "outside-temp-mode");
  const temp = fs.mkdtempSync(path.join(root, TEMP_SESSION_PREFIX));
  fs.mkdirSync(normal, { recursive: true });
  try {
    assert.throws(() => createTemporaryUserDataPath({ normalUserDataPath: normal, tempRoot: root, env: {} }), /explicitly requested/);
    assert.throws(() => assertSafeTemporaryUserDataPath({ tempUserDataPath: normal, normalUserDataPath: normal, tempRoot: root }), /cannot match/);
    assert.throws(() => assertSafeTemporaryUserDataPath({ tempUserDataPath: outside, normalUserDataPath: normal, tempRoot: root }), /inside the system temp/);
    const link = path.join(root, `${TEMP_SESSION_PREFIX}link`);
    try {
      fs.symlinkSync(temp, link, process.platform === "win32" ? "junction" : "dir");
      assert.throws(() => assertSafeTemporaryUserDataPath({ tempUserDataPath: link, normalUserDataPath: normal, tempRoot: root }), /symbolic link/);
    } catch (error) {
      if (error.code !== "EPERM") throw error;
    }
  } finally {
    cleanup(root);
  }
});

test("app path override happens before SQLite and keeps the normal path untouched", () => {
  const normal = path.join(os.tmpdir(), "prototipo-caja-fiambreria-normal");
  const app = {
    paths: { userData: normal },
    getPath(name) {
      return this.paths[name];
    },
    setPath(name, value) {
      this.paths[name] = value;
    },
  };
  const paths = applyTemporaryUserDataPath(app, { env: { [TEMP_MODE_ENV]: "1" } });
  try {
    assert.equal(app.getPath("userData"), paths.tempUserDataPath);
    assert.equal(paths.normalUserDataPath, path.resolve(normal));
    assert.notEqual(getDatabasePath(paths.tempUserDataPath), getDatabasePath(paths.normalUserDataPath));
  } finally {
    fs.rmSync(paths.tempUserDataPath, { recursive: true, force: true });
  }
});

test("temporary SQLite migrates to current schema, seeds TEST fixtures idempotently and cleans up after close", () => {
  const normal = path.join(os.tmpdir(), "prototipo-caja-fiambreria-normal");
  const tempUserDataPath = createTemporaryUserDataPath({ normalUserDataPath: normal, env: { [TEMP_MODE_ENV]: "1" } });
  try {
    const db = initializeDatabase({ userDataPath: tempUserDataPath });
    const firstSeed = seedTemporaryTestData(db);
    const secondSeed = seedTemporaryTestData(db);
    const repositories = createRepositories(db);
    const integrity = Object.values(db.prepare("PRAGMA integrity_check").get())[0];
    assert.equal(integrity, "ok");
    assert.equal(Number(db.prepare("SELECT value FROM app_metadata WHERE key = 'schema_version'").get().value), SCHEMA_VERSION);
    assert.equal(firstSeed.seeded, true);
    assert.equal(secondSeed.seeded, false);
    assert.equal(repositories.suppliers.get("test-supplier").name, "PROVEEDOR DE PRUEBA");
    assert.equal(repositories.products.list({ includeInactive: true, search: "TEST-" }).length, 3);
    assert.equal(repositories.products.count(), 3);
    const backupService = createBackupService({ userDataPath: tempUserDataPath, database: db });
    const backup = backupService.create("manual");
    assert.equal(fs.existsSync(path.join(tempUserDataPath, "backups")), true);
    assert.equal(backup.status, "Correcta");
    assert.throws(() => assertExternalEffectAllowed({ temporaryTestMode: true, effect: "Exportar diagnóstico" }), /MODO DE PRUEBA/);
    assert.doesNotThrow(() => assertExternalEffectAllowed({ temporaryTestMode: false, effect: "Exportar diagnóstico" }));
    closeDatabase();
    const cleanupResult = removeTemporarySessionDirectory(tempUserDataPath);
    assert.equal(cleanupResult.removed, true);
    assert.equal(fs.existsSync(tempUserDataPath), false);
  } finally {
    cleanup(tempUserDataPath);
  }
});

test("renderer and window expose only the safe temporary-mode signal", () => {
  const preload = fs.readFileSync(path.resolve("electron", "preload.cjs"), "utf8");
  const appSource = fs.readFileSync(path.resolve("src", "App.jsx"), "utf8");
  const mainSource = fs.readFileSync(path.resolve("electron", "main.mjs"), "utf8");
  assert.match(preload, /isTemporaryTestMode/);
  assert.doesNotMatch(preload, /tempUserDataPath|tempDatabasePath|normalDatabasePath/);
  assert.match(appSource, /MODO DE PRUEBA — BASE TEMPORAL/);
  assert.match(appSource, /isTemporaryTestMode/);
  assert.match(mainSource, /Prototype — MODO DE PRUEBA/);
});
