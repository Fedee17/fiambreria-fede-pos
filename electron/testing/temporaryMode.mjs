import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getDatabasePath } from "../database/database.mjs";
import { createRepositories } from "../database/repositories/index.mjs";
import { runInTransaction } from "../database/valueConverters.mjs";

export const TEMP_MODE_ENV = "POS_FIAMBRERIA_TEMP_MODE";
export const TEMP_SESSION_PREFIX = "fiambreria-fede-electron-test-";

export function resolveRuntimeMode({ argv = process.argv, env = process.env } = {}) {
  return {
    supportMode: argv.includes("--support-mode") || env.POS_FIAMBRERIA_SUPPORT_MODE === "1",
    temporaryTestMode: argv.includes("--temporary-test-mode") && env[TEMP_MODE_ENV] === "1",
  };
}

function realpathIfExists(targetPath) {
  return fs.existsSync(targetPath) ? fs.realpathSync.native(targetPath) : path.resolve(targetPath);
}

function startsWithPath(child, parent) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function assertSafeTemporaryUserDataPath({ tempUserDataPath, normalUserDataPath, tempRoot = os.tmpdir() }) {
  if (!tempUserDataPath || !normalUserDataPath) throw new Error("Temporary mode paths are incomplete.");
  if (fs.existsSync(tempUserDataPath) && fs.lstatSync(tempUserDataPath).isSymbolicLink()) throw new Error("Temporary userData cannot be a symbolic link.");
  const resolvedTempRoot = fs.realpathSync.native(tempRoot);
  const resolvedTemp = realpathIfExists(tempUserDataPath);
  const resolvedNormal = realpathIfExists(normalUserDataPath);
  if (!startsWithPath(resolvedTemp, resolvedTempRoot)) throw new Error("Temporary userData must be inside the system temp directory.");
  if (resolvedTemp === resolvedNormal) throw new Error("Temporary userData cannot match normal userData.");
  if (!path.basename(resolvedTemp).startsWith(TEMP_SESSION_PREFIX)) throw new Error("Temporary userData name is not recognized.");
  const tempDatabasePath = path.resolve(getDatabasePath(resolvedTemp));
  const normalDatabasePath = path.resolve(getDatabasePath(resolvedNormal));
  if (tempDatabasePath === normalDatabasePath) throw new Error("Temporary SQLite path cannot match the real SQLite path.");
  const tempBackupDir = path.resolve(resolvedTemp, "backups");
  const normalBackupDir = path.resolve(resolvedNormal, "backups");
  if (tempBackupDir === normalBackupDir) throw new Error("Temporary backup path cannot match the real backup path.");
  return { tempUserDataPath: resolvedTemp, normalUserDataPath: resolvedNormal, tempDatabasePath, normalDatabasePath, tempBackupDir, normalBackupDir };
}

export function createTemporaryUserDataPath({ normalUserDataPath, tempRoot = os.tmpdir(), env = process.env } = {}) {
  if (env[TEMP_MODE_ENV] !== "1") throw new Error("Temporary mode was not explicitly requested.");
  const tempUserDataPath = fs.mkdtempSync(path.join(tempRoot, TEMP_SESSION_PREFIX));
  return assertSafeTemporaryUserDataPath({ tempUserDataPath, normalUserDataPath, tempRoot }).tempUserDataPath;
}

export function applyTemporaryUserDataPath(app, { tempRoot = os.tmpdir(), env = process.env } = {}) {
  const normalUserDataPath = app.getPath("userData");
  const tempUserDataPath = createTemporaryUserDataPath({ normalUserDataPath, tempRoot, env });
  app.setPath("userData", tempUserDataPath);
  return assertSafeTemporaryUserDataPath({ tempUserDataPath, normalUserDataPath, tempRoot });
}

export function seedTemporaryTestData(database) {
  const repositories = createRepositories(database);
  if (repositories.products.get("test-product-unit")) {
    return {
      seeded: false,
      products: repositories.products.list({ includeInactive: true, search: "TEST-" }).length,
      suppliers: repositories.suppliers.list({ includeInactive: true, search: "PROVEEDOR DE PRUEBA" }).length,
    };
  }
  runInTransaction(database, () => {
    repositories.suppliers.save({ id: "test-supplier", name: "PROVEEDOR DE PRUEBA", active: true, notes: "Fixture temporal TEST-" });
    repositories.products.save({
      id: "test-product-unit",
      internalCode: "TEST-UNIT",
      barcode: "TEST-0001",
      name: "TEST Producto unidad",
      category: "Pruebas",
      unitType: "unit",
      salePrice: 140,
      importedCost: 100,
      averageCost: 100,
      lastPurchaseCost: 100,
      gainPercent: 40,
      stock: 10,
      controlsStock: true,
      active: true,
      costPendingReview: false,
    });
    repositories.products.save({
      id: "test-product-kg",
      internalCode: "TEST-KG",
      barcode: "TEST-0002",
      name: "TEST Producto kilogramo",
      category: "Pruebas",
      unitType: "kg",
      salePrice: 1750,
      importedCost: 1250,
      averageCost: 1250,
      lastPurchaseCost: 1250,
      gainPercent: 40,
      stock: 5,
      controlsStock: true,
      active: true,
      costPendingReview: false,
    });
    repositories.products.save({
      id: "test-product-no-stock",
      internalCode: "TEST-NOSTOCK",
      barcode: "TEST-0003",
      name: "TEST Producto sin stock",
      category: "Pruebas",
      unitType: "unit",
      salePrice: 220,
      importedCost: 200,
      averageCost: 200,
      lastPurchaseCost: 200,
      gainPercent: 10,
      stock: 0,
      controlsStock: false,
      active: true,
      costPendingReview: false,
    });
  });
  return { seeded: true, products: 3, suppliers: 1 };
}

export function assertExternalEffectAllowed({ temporaryTestMode, effect }) {
  if (temporaryTestMode) throw new Error(`${effect} bloqueado en MODO DE PRUEBA.`);
}

export function removeTemporarySessionDirectory(tempUserDataPath, { tempRoot = os.tmpdir() } = {}) {
  if (!tempUserDataPath) return { removed: false };
  const normalUserDataPath = path.join(tempRoot, `${TEMP_SESSION_PREFIX}normal-${randomUUID()}`);
  const resolved = assertSafeTemporaryUserDataPath({ tempUserDataPath, normalUserDataPath, tempRoot }).tempUserDataPath;
  for (const suffix of ["-wal", "-shm"]) fs.rmSync(`${getDatabasePath(resolved)}${suffix}`, { force: true });
  fs.rmSync(resolved, { recursive: true, force: false });
  return { removed: true, path: resolved };
}
