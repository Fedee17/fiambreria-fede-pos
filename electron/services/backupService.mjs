import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getDatabasePath, getOpenDatabasePath, initializeDatabase, closeDatabase } from "../database/database.mjs";
import { runMigrations, SCHEMA_VERSION } from "../database/migrations.mjs";

const BACKUP_DIR = "backups";
const CATALOG_FILE = "backup-catalog.json";
const KEEP_DAILY = 7;
const KEEP_WEEKLY = 4;
const KEEP_PRE_RESTORE = 5;
export const APP_NAME = "Sistema de gestión";
const TYPE_LABELS = {
  latest: "Copia automática reciente",
  daily: "Copia diaria",
  weekly: "Copia semanal",
  manual: "Copia manual",
  migration: "Migración inicial",
  "pre-restore": "Antes de una restauración",
  "pre-test-data-cleanup": "Antes de limpiar datos de prueba",
};

function nowIso() {
  return new Date().toISOString();
}

function dateStamp(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function weekStamp(date = new Date()) {
  const current = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = current.getUTCDay() || 7;
  current.setUTCDate(current.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(current.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((current - yearStart) / 86400000) + 1) / 7);
  return `${current.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function sanitize(value) {
  return String(value ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 90) || "backup";
}

function ensureDir(userDataPath) {
  const dir = path.join(userDataPath, BACKUP_DIR);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function backupCatalogPath(userDataPath) {
  return path.join(ensureDir(userDataPath), CATALOG_FILE);
}

function escapeSqlString(value) {
  return String(value).replace(/'/g, "''");
}

function safeResolve(baseDir, fileName) {
  if (path.basename(fileName) !== fileName) throw new Error("Identificador de copia inválido.");
  const resolved = path.resolve(baseDir, fileName);
  const base = path.resolve(baseDir);
  if (!resolved.startsWith(`${base}${path.sep}`)) throw new Error("Ruta de copia inválida.");
  return resolved;
}

function readCatalog(userDataPath) {
  const file = backupCatalogPath(userDataPath);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function writeCatalog(userDataPath, items) {
  const file = backupCatalogPath(userDataPath);
  const temp = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ version: 1, updatedAt: nowIso(), items }, null, 2), "utf8");
  fs.renameSync(temp, file);
}

function getInstallationId(database) {
  return database.prepare("SELECT value FROM app_metadata WHERE key = ?").get("installation_id")?.value ?? "unknown";
}

function getSchemaVersion(database) {
  return Number(database.prepare("SELECT value FROM app_metadata WHERE key = ?").get("schema_version")?.value ?? 0);
}

function verifySqliteFile(filePath) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size <= 0) throw new Error("La copia no existe o está vacía.");
  const db = new DatabaseSync(filePath, { readonly: true });
  try {
    const integrityRow = db.prepare("PRAGMA integrity_check").get();
    const integrity = Object.values(integrityRow ?? {})[0];
    if (integrity !== "ok") throw new Error("La copia no pasó la revisión de integridad.");
    const metadataExists = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'app_metadata'").get().count === 1;
    if (!metadataExists) throw new Error("La copia no pertenece a esta aplicación.");
    const schemaVersion = Number(db.prepare("SELECT value FROM app_metadata WHERE key = ?").get("schema_version")?.value ?? 0);
    if (schemaVersion > SCHEMA_VERSION) throw new Error("La copia fue creada con una versión futura incompatible.");
    const productsTable = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'products'").get().count;
    const suppliersTable = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'suppliers'").get().count;
    return { integrity: "ok", schemaVersion, productsTable, suppliersTable };
  } finally {
    db.close();
  }
}

function vacuumInto(database, finalPath) {
  const tempPath = `${finalPath}.${randomUUID()}.tmp`;
  const oldPath = `${finalPath}.${randomUUID()}.old`;
  try {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
    database.exec(`VACUUM INTO '${escapeSqlString(tempPath)}'`);
    verifySqliteFile(tempPath);
    if (fs.existsSync(finalPath)) fs.renameSync(finalPath, oldPath);
    fs.renameSync(tempPath, finalPath);
    fs.rmSync(oldPath, { force: true });
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    if (!fs.existsSync(finalPath) && fs.existsSync(oldPath)) fs.renameSync(oldPath, finalPath);
    throw error;
  }
}

function safeBackupItem(item) {
  return {
    id: item.id,
    type: TYPE_LABELS[item.type] ?? "Copia",
    createdAt: item.createdAt,
    size: item.size,
    sizeLabel: friendlySize(item.size),
    status: item.status === "ok" ? "Correcta" : "Requiere revisión",
    canRestore: item.status === "ok",
  };
}

function friendlySize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function sortNewest(items) {
  return [...items].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function inferLegacyType(fileName) {
  if (fileName.startsWith("latest--")) return "latest";
  if (fileName.startsWith("daily-")) return "daily";
  if (fileName.startsWith("weekly-")) return "weekly";
  if (fileName.includes("--pre-restore--")) return "pre-restore";
  if (fileName.includes("--migration--")) return "migration";
  if (fileName.includes("--manual--")) return "manual";
  return "manual";
}

function inferCreatedAt(fileName, stat) {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(fileName);
  if (match) return `${match[1]}:${match[2]}:${match[3]}.${match[4]}Z`;
  const daily = /^daily-(\d{4}-\d{2}-\d{2})/.exec(fileName);
  if (daily) return `${daily[1]}T23:59:59.000Z`;
  return stat.mtime.toISOString();
}

function removeCatalogItem(userDataPath, item) {
  try {
    fs.rmSync(safeResolve(ensureDir(userDataPath), item.fileName), { force: true });
  } catch {
    // Retention must never fail the user operation.
  }
}

export class GoogleDriveBackupProvider {
  constructor() {
    this.available = false;
  }
}

export function createBackupService({ userDataPath, database, debounceMs = 800 }) {
  if (!userDataPath) {
    return {
      APP_NAME,
      getStatus() {
        return { provider: "local", cloudConfigured: false, count: 0, totalSize: 0, totalSizeLabel: "0 B", lastBackup: null, lastAutomaticBackup: null, lastError: null, restoreAvailable: false, maintenance: false };
      },
      create() {
        throw new Error("Backups no configurados.");
      },
      queueAutomaticBackup() {
        return { queued: false };
      },
      flushAutomaticBackup() {
        return null;
      },
      list() {
        return [];
      },
      verify() {
        throw new Error("Copia no encontrada.");
      },
      restore() {
        throw new Error("Restauración no disponible.");
      },
      isMaintenance() {
        return false;
      },
    };
  }
  let runningBackup = false;
  let queuedAfterRun = false;
  let debounceTimer = null;
  let maintenance = false;
  let restoring = false;
  let lastAutomaticResult = null;
  let lastError = null;

  const backupDir = ensureDir(userDataPath);

  function getCatalog() {
    const current = readCatalog(userDataPath).filter((item) => item?.id && item?.fileName);
    const known = new Set(current.map((item) => item.fileName));
    const discovered = fs.readdirSync(backupDir)
      .filter((fileName) => fileName.endsWith(".sqlite") && !known.has(fileName))
      .map((fileName) => {
        const filePath = safeResolve(backupDir, fileName);
        const stat = fs.statSync(filePath);
        let verification = { integrity: "unknown", schemaVersion: 0 };
        try {
          verification = verifySqliteFile(filePath);
        } catch {
          verification = { integrity: "failed", schemaVersion: 0 };
        }
        return {
          id: `${inferLegacyType(fileName)}-${randomUUID()}`,
          type: inferLegacyType(fileName),
          fileName,
          createdAt: inferCreatedAt(fileName, stat),
          size: stat.size,
          status: verification.integrity === "ok" ? "ok" : "failed",
          integrity: verification.integrity,
          schemaVersion: verification.schemaVersion,
          installationId: "legacy",
          reason: "Copia existente incorporada al catálogo",
          verifiedAt: nowIso(),
        };
      });
    if (discovered.length) {
      const merged = sortNewest([...current, ...discovered]);
      writeCatalog(userDataPath, merged);
      return merged;
    }
    return current;
  }

  function saveCatalog(items) {
    writeCatalog(userDataPath, sortNewest(items));
  }

  function upsertCatalogItem(nextItem) {
    const items = getCatalog().filter((item) => item.id !== nextItem.id && item.fileName !== nextItem.fileName);
    items.push(nextItem);
    saveCatalog(applyRetention(items));
    return nextItem;
  }

  function fileNameFor(type, date = new Date()) {
    const installationId = sanitize(getInstallationId(database));
    if (type === "latest") return `latest--${installationId}.sqlite`;
    if (type === "daily") return `daily-${dateStamp(date)}--${installationId}.sqlite`;
    if (type === "weekly") return `weekly-${weekStamp(date)}--${installationId}.sqlite`;
    return `${date.toISOString().replace(/[:.]/g, "-")}--${sanitize(type)}--${installationId}.sqlite`;
  }

  function createBackup({ type = "manual", reason = "" } = {}) {
    if (maintenance && type !== "pre-restore") throw new Error("La aplicación está en mantenimiento.");
    if (runningBackup) throw new Error("Ya se está creando una copia.");
    const databasePath = getOpenDatabasePath();
    if (!databasePath || !fs.existsSync(databasePath)) throw new Error("No hay base abierta para respaldar.");
    runningBackup = true;
    try {
      const createdAt = nowIso();
      const fileName = fileNameFor(type, new Date(createdAt));
      const finalPath = safeResolve(backupDir, fileName);
      vacuumInto(database, finalPath);
      const verification = verifySqliteFile(finalPath);
      const item = upsertCatalogItem({
        id: type === "latest" ? "latest" : `${type}-${randomUUID()}`,
        type,
        fileName,
        createdAt,
        size: fs.statSync(finalPath).size,
        status: "ok",
        integrity: verification.integrity,
        schemaVersion: verification.schemaVersion,
        installationId: getInstallationId(database),
        reason: String(reason ?? "").slice(0, 160),
        verifiedAt: nowIso(),
      });
      lastError = null;
      if (["latest", "daily", "weekly"].includes(type)) lastAutomaticResult = item;
      return item;
    } catch (error) {
      lastError = String(error?.message ?? error).slice(0, 300);
      throw error;
    } finally {
      runningBackup = false;
    }
  }

  function createAutomaticSet() {
    const latest = createBackup({ type: "latest", reason: "Cambio en datos maestros" });
    createBackup({ type: "daily", reason: "Copia diaria automática" });
    createBackup({ type: "weekly", reason: "Copia semanal automática" });
    return latest;
  }

  async function drainAutomaticQueue() {
    if (runningBackup || maintenance) {
      queuedAfterRun = true;
      return;
    }
    runningBackup = true;
    try {
      runningBackup = false;
      createAutomaticSet();
    } finally {
      runningBackup = false;
      if (queuedAfterRun) {
        queuedAfterRun = false;
        queueAutomaticBackup();
      }
    }
  }

  function queueAutomaticBackup() {
    if (maintenance) return { queued: false, maintenance: true };
    if (runningBackup) {
      queuedAfterRun = true;
      return { queued: true };
    }
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      drainAutomaticQueue().catch((error) => {
        lastError = String(error?.message ?? error).slice(0, 300);
      });
    }, debounceMs);
    return { queued: true };
  }

  function flushAutomaticBackup() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    return drainAutomaticQueue();
  }

  function applyRetention(items) {
    const next = sortNewest(items);
    const grouped = new Map();
    for (const type of ["daily", "weekly", "pre-restore"]) {
      grouped.set(type, next.filter((item) => item.type === type));
    }
    const remove = new Set();
    for (const item of grouped.get("daily").slice(KEEP_DAILY)) remove.add(item.id);
    for (const item of grouped.get("weekly").slice(KEEP_WEEKLY)) remove.add(item.id);
    for (const item of grouped.get("pre-restore").slice(KEEP_PRE_RESTORE)) remove.add(item.id);
    for (const item of next) {
      if (remove.has(item.id)) removeCatalogItem(userDataPath, item);
    }
    return next.filter((item) => !remove.has(item.id));
  }

  function getBackupById(id) {
    const clean = sanitize(id);
    const item = getCatalog().find((backup) => backup.id === clean);
    if (!item) throw new Error("Copia no encontrada.");
    const filePath = safeResolve(backupDir, item.fileName);
    return { item, filePath };
  }

  function verify(id) {
    const { item, filePath } = getBackupById(id);
    const result = verifySqliteFile(filePath);
    const updated = { ...item, status: "ok", integrity: result.integrity, schemaVersion: result.schemaVersion, verifiedAt: nowIso(), size: fs.statSync(filePath).size };
    upsertCatalogItem(updated);
    return updated;
  }

  function restore(id, { simulateFailureBeforeReplace = false, simulateFailureAfterReplace = false } = {}) {
    if (restoring) throw new Error("Ya hay una restauración en curso.");
    const { item, filePath } = getBackupById(id);
    const backupCheck = verifySqliteFile(filePath);
    if (backupCheck.schemaVersion > SCHEMA_VERSION) throw new Error("La copia no es compatible con esta versión.");
    const activePath = getDatabasePath(userDataPath);
    const dataDir = path.dirname(activePath);
    const oldPath = path.join(dataDir, `business.before-restore-${Date.now()}.sqlite`);
    maintenance = true;
    restoring = true;
    let preRestore = null;
    // True only once the active database file has been moved aside. Before that point a failure
    // must leave the active database exactly as it was: never delete it during recovery.
    let activeMoved = false;
    try {
      preRestore = createBackup({ type: "pre-restore", reason: `Antes de restaurar ${item.id}` });
      verify(preRestore.id);
      if (simulateFailureBeforeReplace) throw new Error("Fallo simulado anterior al reemplazo.");
      closeDatabase();
      for (const suffix of ["-wal", "-shm"]) fs.rmSync(`${activePath}${suffix}`, { force: true });
      if (fs.existsSync(activePath)) fs.renameSync(activePath, oldPath);
      activeMoved = true;
      fs.copyFileSync(filePath, activePath);
      if (simulateFailureAfterReplace) throw new Error("Fallo simulado posterior al reemplazo.");
      const restoredDb = initializeDatabase({ userDataPath });
      runMigrations(restoredDb);
      const restoredIntegrity = verifySqliteFile(activePath);
      if (restoredIntegrity.integrity !== "ok") throw new Error("La base restaurada no pasó la verificación.");
      restoredDb.prepare("SELECT COUNT(*) AS count FROM products").get();
      restoredDb.prepare("SELECT COUNT(*) AS count FROM suppliers").get();
      fs.rmSync(oldPath, { force: true });
      return { restored: true, message: "La copia se restauró correctamente.", preRestore: safeBackupItem(preRestore) };
    } catch (error) {
      try {
        if (activeMoved) {
          closeDatabase();
          fs.rmSync(activePath, { force: true });
          for (const suffix of ["-wal", "-shm"]) fs.rmSync(`${activePath}${suffix}`, { force: true });
          if (fs.existsSync(oldPath)) fs.renameSync(oldPath, activePath);
        }
        // If the active file was never moved, this only reopens it (or keeps it open).
        const recovered = initializeDatabase({ userDataPath });
        verifySqliteFile(activePath);
        recovered.prepare("SELECT COUNT(*) AS count FROM products").get();
        lastError = String(error?.message ?? error).slice(0, 300);
        return {
          restored: false,
          recovered: true,
          message: activeMoved
            ? "No pudimos restaurar la copia. Tus datos anteriores fueron recuperados."
            : "No pudimos restaurar la copia. Tus datos actuales no se modificaron.",
          technicalError: lastError,
        };
      } catch (recoveryError) {
        lastError = `Restauración y recuperación fallidas: ${recoveryError?.message ?? recoveryError}`.slice(0, 300);
        throw new Error("No pudimos restaurar ni recuperar automáticamente. Se conservaron los archivos disponibles.");
      }
    } finally {
      restoring = false;
      maintenance = false;
    }
  }

  function list({ technical = false } = {}) {
    return sortNewest(getCatalog()).map((item) => technical ? { ...item, path: safeResolve(backupDir, item.fileName) } : safeBackupItem(item));
  }

  return {
    APP_NAME,
    getStatus({ technical = false } = {}) {
      const backups = list({ technical });
      const totalSize = getCatalog().reduce((sum, backup) => sum + (Number(backup.size) || 0), 0);
      return {
        provider: "local",
        cloudConfigured: false,
        backupDir: technical ? backupDir : undefined,
        count: backups.length,
        totalSize,
        totalSizeLabel: friendlySize(totalSize),
        lastBackup: backups[0] ?? null,
        lastAutomaticBackup: lastAutomaticResult ? (technical ? lastAutomaticResult : safeBackupItem(lastAutomaticResult)) : null,
        lastError,
        restoreAvailable: true,
        maintenance,
      };
    },
    create(type = "manual") {
      return safeBackupItem(createBackup({ type, reason: type === "manual" ? "Copia manual" : "" }));
    },
    queueAutomaticBackup,
    flushAutomaticBackup,
    list,
    verify(id) {
      return safeBackupItem(verify(id));
    },
    restore(id, options) {
      return restore(id, options);
    },
    isMaintenance() {
      return maintenance;
    },
    getBackupById,
    _createBackupRaw: createBackup,
  };
}
