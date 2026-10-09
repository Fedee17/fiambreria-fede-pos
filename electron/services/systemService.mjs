import fs from "node:fs";
import { getOpenDatabasePath, getDatabaseStatus } from "../database/database.mjs";
import { APP_NAME } from "./backupService.mjs";

function sizeOf(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function integrity(database) {
  const row = database.prepare("PRAGMA integrity_check").get();
  return Object.values(row ?? {})[0] ?? "unknown";
}

function friendlySize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function simplifiedIntegrity(value) {
  return value === "ok" ? "Correcto" : "Requiere revisión";
}

function backupResult(backups, lastError) {
  if (lastError) return "No se pudo crear";
  if (backups.lastBackup) return "Completada";
  return "Pendiente";
}

function buildCustomerStatus({ database, repositories, migrationService, backupService }) {
  const backups = backupService.getStatus();
  const migration = migrationService.getStatus();
  const integrityValue = integrity(database);
  const dataStatus = simplifiedIntegrity(integrityValue);
  const lastError = migration.lastError || null;
  const lastBackupResult = backupResult(backups, lastError);
  return {
    generalStatus: dataStatus === "Correcto" && !lastError ? "Funcionando correctamente" : "Requiere atención",
    automaticBackupsStatus: "Activadas",
    lastBackupAt: backups.lastBackup?.createdAt ?? null,
    backupCount: backups.count,
    backupTotalSize: backups.totalSize,
    backupTotalSizeLabel: friendlySize(backups.totalSize),
    lastBackupResult,
    dataStatus,
    restoreAvailable: backups.restoreAvailable === true,
    productCount: repositories.products.count(),
    supplierCount: repositories.suppliers.count(),
    backups: backupService.list(),
    lastOperations: [
      backups.lastBackup ? `Última copia ${backups.lastBackup.type}` : "Sin copias registradas",
      migration.status === "completed" ? "Datos iniciales preparados" : "Datos iniciales pendientes",
    ],
    errorCodes: lastError ? ["DATA_ATTENTION"] : [],
  };
}

export function createSystemService({ database, repositories, migrationService, backupService, supportMode = false }) {
  return {
    getCustomerBackupStatus() {
      return buildCustomerStatus({ database, repositories, migrationService, backupService });
    },
    getTechnicalDiagnostics() {
      if (!supportMode) throw new Error("Diagnóstico técnico no disponible.");
      const databasePath = getOpenDatabasePath();
      const backups = backupService.getStatus({ technical: true });
      const migration = migrationService.getStatus();
      return {
        electron: process.versions.electron ?? null,
        node: process.versions.node,
        sqlite: process.versions.sqlite ?? null,
        database: {
          ...getDatabaseStatus(),
          path: databasePath,
          size: databasePath ? sizeOf(databasePath) : 0,
          integrity: integrity(database),
        },
        counts: {
          products: repositories.products.count(),
          suppliers: repositories.suppliers.count(),
          sales: database.prepare("SELECT COUNT(*) AS count FROM sales").get().count,
          purchases: database.prepare("SELECT COUNT(*) AS count FROM purchases").get().count,
          stockMovements: database.prepare("SELECT COUNT(*) AS count FROM stock_movements").get().count,
        },
        migration,
        backups,
        lastOperation: "diagnostics",
        lastError: migration.lastError || null,
      };
    },
    exportCustomerDiagnostics() {
      const status = buildCustomerStatus({ database, repositories, migrationService, backupService });
      return {
        version: "1",
        generatedAt: new Date().toISOString(),
        app: APP_NAME,
        generalStatus: status.generalStatus,
        dataStatus: status.dataStatus,
        productCount: status.productCount,
        supplierCount: status.supplierCount,
        lastBackupAt: status.lastBackupAt,
        backupCount: status.backupCount,
        backupTotalSizeLabel: status.backupTotalSizeLabel,
        lastBackupResult: status.lastBackupResult,
        lastOperations: status.lastOperations,
        errorCodes: status.errorCodes,
      };
    },
    verifyIntegrity() {
      return { integrity: simplifiedIntegrity(integrity(database)) };
    },
  };
}
