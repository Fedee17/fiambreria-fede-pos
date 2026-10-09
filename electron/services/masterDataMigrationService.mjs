import fs from "node:fs";
import path from "node:path";
import { runInTransaction } from "../database/valueConverters.mjs";

const STATUS_KEY = "master_data_migration_status";
const COMPLETED_AT_KEY = "master_data_migration_completed_at";
const PRODUCT_COUNT_KEY = "master_data_migration_products";
const SUPPLIER_COUNT_KEY = "master_data_migration_suppliers";
const ERROR_KEY = "master_data_migration_last_error";
const SOURCE_KEY = "master_data_migration_source";

function nowIso() {
  return new Date().toISOString();
}

function safeError(error) {
  return String(error?.message ?? error ?? "Error desconocido").slice(0, 400);
}

function normalizeText(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function normalizeProduct(product) {
  const unitType = ["unit", "kg", "variable"].includes(product.unitType) ? product.unitType : "unit";
  const controlsStock = unitType !== "variable" && product.controlsStock !== false;
  const internalCode = String(product.internalCode ?? "").trim();
  const name = String(product.name ?? "").trim();
  if (!product.id || !internalCode || !name) throw new Error("Producto inválido en la migración.");
  return {
    ...product,
    id: String(product.id),
    internalCode,
    barcode: String(product.barcode ?? "").trim(),
    name,
    category: String(product.category ?? "Sin clasificar").trim() || "Sin clasificar",
    unitType,
    salePrice: product.salePrice ?? null,
    importedCost: product.importedCost ?? product.costPrice ?? product.averageCost ?? 0,
    averageCost: product.averageCost ?? 0,
    stock: controlsStock ? Number(product.stock ?? 0) : null,
    importedStock: controlsStock ? Math.max(0, Number(product.importedStock ?? 0)) : null,
    stockMin: product.stockMin ?? product.minimumStock ?? null,
    controlsStock,
    isGeneric: Boolean(product.isGeneric || unitType === "variable"),
    active: product.active !== false,
    costPendingReview: product.costPendingReview === true,
    sourceRow: product.sourceRow ?? null,
    searchText: normalizeText(`${internalCode} ${product.barcode ?? ""} ${name} ${product.category ?? ""}`),
  };
}

function normalizeSupplier(supplier) {
  const name = String(supplier.name ?? "").trim();
  if (!name) throw new Error("Proveedor inválido en la migración.");
  return {
    ...supplier,
    id: String(supplier.id ?? `supplier-${Date.now()}-${Math.random().toString(16).slice(2)}`),
    name,
    legalName: String(supplier.legalName ?? "").trim(),
    cuit: String(supplier.cuit ?? "").replace(/\D/g, ""),
    phone: String(supplier.phone ?? "").trim(),
    email: String(supplier.email ?? "").trim(),
    address: String(supplier.address ?? "").trim(),
    contactName: String(supplier.contactName ?? "").trim(),
    notes: String(supplier.notes ?? "").trim(),
    active: supplier.active !== false,
  };
}

function getMeta(database, key) {
  return database.prepare("SELECT value FROM app_metadata WHERE key = ?").get(key)?.value ?? null;
}

function setMeta(database, key, value) {
  database.prepare(`
    INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, String(value), nowIso());
}

function ensureNoDuplicates(items, key, label) {
  const seen = new Set();
  for (const item of items) {
    const value = String(item[key] ?? "").trim();
    if (!value) continue;
    if (seen.has(value)) throw new Error(`Valor duplicado en migración: ${label} ${value}.`);
    seen.add(value);
  }
}

function backupLegacyJson(userDataPath, payload) {
  const dir = path.join(userDataPath, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}--legacy-localstorage-master-data.json`);
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
  return { path: filePath, size: fs.statSync(filePath).size };
}

export function createMasterDataMigrationService({ database, repositories, userDataPath, backupService }) {
  return {
    getStatus() {
      return {
        status: getMeta(database, STATUS_KEY) ?? "pending",
        completedAt: getMeta(database, COMPLETED_AT_KEY),
        source: getMeta(database, SOURCE_KEY),
        products: Number(getMeta(database, PRODUCT_COUNT_KEY) ?? 0),
        suppliers: Number(getMeta(database, SUPPLIER_COUNT_KEY) ?? 0),
        lastError: getMeta(database, ERROR_KEY),
        sqliteProducts: repositories.products.count(),
        sqliteSuppliers: repositories.suppliers.count(),
      };
    },
    importMasterData(payload) {
      if (!payload || typeof payload !== "object") throw new Error("Payload de migración inválido.");
      const status = this.getStatus();
      if (status.status === "completed") return { skipped: true, ...status };

      const existingProducts = repositories.products.count();
      const existingSuppliers = repositories.suppliers.count();
      if (existingProducts > 0 || existingSuppliers > 0) {
        const message = "SQLite ya contiene Productos o Proveedores; no se sobrescribe automáticamente.";
        setMeta(database, STATUS_KEY, "blocked");
        setMeta(database, ERROR_KEY, message);
        throw new Error(message);
      }

      const products = Array.isArray(payload.products) ? payload.products.map(normalizeProduct) : [];
      const suppliers = Array.isArray(payload.suppliers) ? payload.suppliers.map(normalizeSupplier) : [];
      ensureNoDuplicates(products, "id", "id producto");
      ensureNoDuplicates(products, "internalCode", "código interno");
      ensureNoDuplicates(products.filter((product) => product.barcode), "barcode", "código de barras");
      ensureNoDuplicates(suppliers, "id", "id proveedor");
      ensureNoDuplicates(suppliers.filter((supplier) => supplier.cuit), "cuit", "CUIT");

      const legacyBackup = backupLegacyJson(userDataPath, {
        createdAt: nowIso(),
        source: "renderer-localStorage",
        productsCount: products.length,
        suppliersCount: suppliers.length,
        raw: payload.legacyLocalStorage ?? {},
      });

      try {
        runInTransaction(database, () => {
          for (const product of products) repositories.products.save(product);
          for (const supplier of suppliers) repositories.suppliers.save(supplier);
          setMeta(database, STATUS_KEY, "completed");
          setMeta(database, COMPLETED_AT_KEY, nowIso());
          setMeta(database, SOURCE_KEY, "localStorage");
          setMeta(database, PRODUCT_COUNT_KEY, products.length);
          setMeta(database, SUPPLIER_COUNT_KEY, suppliers.length);
          setMeta(database, ERROR_KEY, "");
        });
        const sqliteBackup = backupService.create("migration");
        return {
          status: "completed",
          products: products.length,
          suppliers: suppliers.length,
          legacyBackup,
          sqliteBackup,
          verification: this.verify(),
        };
      } catch (error) {
        setMeta(database, STATUS_KEY, "failed");
        setMeta(database, ERROR_KEY, safeError(error));
        throw error;
      }
    },
    verify() {
      return {
        products: repositories.products.count(),
        suppliers: repositories.suppliers.count(),
        status: getMeta(database, STATUS_KEY) ?? "pending",
      };
    },
  };
}
