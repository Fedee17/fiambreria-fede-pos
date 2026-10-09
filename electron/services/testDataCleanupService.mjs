const CLEANUP_BACKUP_TYPE = "pre-test-data-cleanup";
const CLEANUP_REASON = "pre-test-data-cleanup";

function nowIso() {
  return new Date().toISOString();
}

function scalar(database, sql, params = []) {
  return database.prepare(sql).get(...params);
}

function countTable(database, table) {
  const exists = scalar(database, "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = ?", [table]).count === 1;
  return exists ? scalar(database, `SELECT COUNT(*) AS count FROM ${table}`).count : 0;
}

function integrity(database) {
  const row = scalar(database, "PRAGMA integrity_check");
  return Object.values(row ?? {})[0];
}

export function getTestDataCleanupCounts(database) {
  return {
    products: countTable(database, "products"),
    productsWithStock: scalar(database, "SELECT COUNT(*) AS count FROM products WHERE COALESCE(stock_quantity_milli, 0) <> 0").count,
    suppliers: countTable(database, "suppliers"),
    purchases: countTable(database, "purchases"),
    purchaseItems: countTable(database, "purchase_items"),
    stockMovements: countTable(database, "stock_movements"),
    sales: countTable(database, "sales"),
    saleItems: countTable(database, "sale_items"),
    salePayments: countTable(database, "sale_payments"),
  };
}

export function getProductPreservationSnapshot(database) {
  return database.prepare(`
    SELECT
      id,
      internal_code,
      barcode,
      name,
      category,
      unit_type,
      sale_price_cents,
      imported_cost_micros,
      average_cost_micros,
      imported_stock_quantity_milli,
      stock_min_quantity_milli,
      controls_stock,
      is_generic,
      active,
      cost_pending_review,
      source_row,
      created_at,
      updated_at
    FROM products
    ORDER BY id
  `).all();
}

function snapshotsEqual(before, after) {
  return JSON.stringify(before) === JSON.stringify(after);
}

function upsertMetadata(database, key, value, at) {
  database.prepare(`
    INSERT INTO app_metadata (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `).run(key, value, at);
}

function assertCleanupResult({ beforeCounts, beforeProducts, afterCounts, afterProducts }) {
  if (!snapshotsEqual(beforeProducts, afterProducts)) {
    throw new Error("La limpieza modificaría datos del catálogo fuera del stock actual.");
  }
  if (afterCounts.products !== beforeCounts.products) {
    throw new Error("La limpieza modificaría la cantidad de productos.");
  }
  if (afterCounts.suppliers !== 0 || afterCounts.purchases !== 0 || afterCounts.purchaseItems !== 0 || afterCounts.stockMovements !== 0) {
    throw new Error("La limpieza no dejó en cero proveedores, compras, items o movimientos.");
  }
  if (afterCounts.productsWithStock !== 0) {
    throw new Error("La limpieza no dejó todos los stocks actuales en cero.");
  }
  if (afterCounts.sales !== beforeCounts.sales || afterCounts.saleItems !== beforeCounts.saleItems || afterCounts.salePayments !== beforeCounts.salePayments) {
    throw new Error("La limpieza modificaría ventas o pagos.");
  }
}

export function createTestDataCleanupService({ database, backupService }) {
  function inspect() {
    return {
      integrity: integrity(database),
      counts: getTestDataCleanupCounts(database),
    };
  }

  function run({ simulateFailure = false } = {}) {
    const initialIntegrity = integrity(database);
    if (initialIntegrity !== "ok") throw new Error(`La base no pasó integrity_check: ${initialIntegrity}`);

    const beforeCounts = getTestDataCleanupCounts(database);
    const beforeProducts = getProductPreservationSnapshot(database);
    const backup = backupService._createBackupRaw({ type: CLEANUP_BACKUP_TYPE, reason: CLEANUP_REASON });
    const verifiedBackup = backupService.verify(backup.id);

    database.exec("BEGIN IMMEDIATE");
    try {
      database.prepare("DELETE FROM purchase_items").run();
      database.prepare("DELETE FROM purchases").run();
      database.prepare("DELETE FROM stock_movements").run();
      database.prepare("DELETE FROM suppliers").run();
      database.prepare("UPDATE products SET stock_quantity_milli = 0").run();

      if (simulateFailure) throw new Error("Fallo simulado de limpieza de datos de prueba.");

      const afterCounts = getTestDataCleanupCounts(database);
      const afterProducts = getProductPreservationSnapshot(database);
      assertCleanupResult({ beforeCounts, beforeProducts, afterCounts, afterProducts });

      const finalIntegrity = integrity(database);
      if (finalIntegrity !== "ok") throw new Error(`La base no pasó integrity_check posterior: ${finalIntegrity}`);

      const completedAt = nowIso();
      upsertMetadata(database, "test_data_cleanup_completed_at", completedAt, completedAt);
      upsertMetadata(database, "test_data_cleanup_backup_id", backup.id, completedAt);
      upsertMetadata(database, "test_data_cleanup_counts_before", JSON.stringify(beforeCounts), completedAt);
      upsertMetadata(database, "test_data_cleanup_counts_after", JSON.stringify(afterCounts), completedAt);
      upsertMetadata(database, "test_data_cleanup_result", "ok", completedAt);

      database.exec("COMMIT");
      return {
        completed: true,
        completedAt,
        backup: verifiedBackup,
        before: beforeCounts,
        after: afterCounts,
        integrity: finalIntegrity,
      };
    } catch (error) {
      try {
        database.exec("ROLLBACK");
      } catch {
        // The original error is more useful to the caller.
      }
      throw error;
    }
  }

  return {
    inspect,
    run,
  };
}
