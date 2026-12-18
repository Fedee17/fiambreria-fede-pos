import fs from "node:fs";
import { createRepositories } from "./database/repositories/index.mjs";
import { createServices } from "./services/index.mjs";
import { assertExternalEffectAllowed } from "./testing/temporaryMode.mjs";
import { quantityToMilli } from "./database/valueConverters.mjs";
import { INVALID_ADJUSTMENT_TYPE_MESSAGE, stockAdjustmentDirection } from "./services/stockAdjustmentTypes.mjs";
import { INVALID_ADJUSTMENT_QUANTITY_MESSAGE } from "./services/stockService.mjs";

function assertNoExtraArgs(args) {
  if (args.length > 0) throw new Error("Unexpected IPC arguments.");
}

function assertPlainObject(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value;
}

function optionalQuery(value) {
  if (value === undefined || value === null) return {};
  return assertPlainObject(value, "query");
}

function requireId(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("id must be a non-empty string.");
  return value.trim();
}

function validateStockAdjustment(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(payload))) throw new Error("Invalid adjustment.");
  const fields = new Set(["id", "productId", "quantity", "reason", "ownerName", "type"]);
  if (Reflect.ownKeys(payload).some((key) => !fields.has(key))) throw new Error("Unexpected adjustment fields.");
  const text = (key, max, required = true) => {
    const value = payload[key];
    if (value === undefined && !required) return undefined;
    if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("Invalid adjustment text.");
    return value.trim();
  };
  if (typeof payload.quantity !== "number" || !Number.isFinite(payload.quantity) ||
      payload.quantity <= 0 || quantityToMilli(payload.quantity) <= 0) throw new Error("Invalid adjustment quantity.");
  const type = text("type", 100, false);
  stockAdjustmentDirection(type);
  return {
    id: text("id", 100), productId: text("productId", 100), quantity: payload.quantity,
    reason: text("reason", 500), ownerName: text("ownerName", 100, false), type,
  };
}

export function registerRepositoryIpcHandlers(ipcMain, database, { trustedSender = () => false } = {}) {
  const getDatabase = typeof database === "function" ? database : () => database;
  const context = () => {
    const db = getDatabase();
    const repositories = createRepositories(db);
    const services = createServices(db, repositories, {
      userDataPath: registerRepositoryIpcHandlers.userDataPath,
      supportMode: registerRepositoryIpcHandlers.supportMode === true,
    });
    return { repositories, services };
  };

  ipcMain.handle("repositories:stock:registerAdjustment", (event, ...args) => {
    const rejected = () => ({ ok: false, code: "VALIDATION_ERROR", error: "No pudimos registrar el ajuste. Revisá el producto, la cantidad y el motivo." });
    let payload;
    try {
      if (!trustedSender(event) || args.length !== 1) return rejected();
      payload = validateStockAdjustment(args[0]);
    } catch (error) {
      if (error?.code === "INVALID_ADJUSTMENT_TYPE") return { ok: false, code: "INVALID_ADJUSTMENT_TYPE", error: INVALID_ADJUSTMENT_TYPE_MESSAGE };
      return rejected();
    }
    try {
      const { services } = context();
      return { ok: true, value: services.stock.registerAdjustment(payload) };
    } catch (error) {
      if (error?.code === "INVALID_ADJUSTMENT_QUANTITY") return { ok: false, code: "INVALID_ADJUSTMENT_QUANTITY", error: INVALID_ADJUSTMENT_QUANTITY_MESSAGE };
      if (error?.code === "INVALID_ADJUSTMENT_TYPE") return { ok: false, code: "INVALID_ADJUSTMENT_TYPE", error: INVALID_ADJUSTMENT_TYPE_MESSAGE };
      if (error?.code === "PRODUCT_NOT_FOUND") return { ok: false, code: "PRODUCT_NOT_FOUND", error: "El producto ya no está disponible. Volvé a seleccionarlo." };
      if (error?.code === "STOCK_NOT_CONTROLLED") return { ok: false, code: "STOCK_NOT_CONTROLLED", error: "Este producto no controla stock. No se puede registrar el ajuste." };
      if (error?.code === "VALIDATION_ERROR") return { ok: false, code: "VALIDATION_ERROR", error: "Este identificador ya se usó para otro movimiento. Revisá el ajuste original." };
      return { ok: false, code: "INTERNAL_ERROR", error: "No pudimos guardar el ajuste. El stock no se modificó. Intentá nuevamente." };
    }
  });

  ipcMain.handle("repositories:products:list", (_event, query, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.products.list(optionalQuery(query));
  });
  ipcMain.handle("repositories:products:count", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.products.count();
  });
  ipcMain.handle("repositories:products:get", (_event, id, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.products.get(requireId(id));
  });
  ipcMain.handle("repositories:products:save", (_event, product, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.products.saveProduct(assertPlainObject(product, "product"));
  });
  ipcMain.handle("repositories:sales:list", (_event, query, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.sales.list(optionalQuery(query));
  });
  ipcMain.handle("repositories:sales:getComplete", (_event, id, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.sales.getComplete(requireId(id));
  });
  ipcMain.handle("repositories:purchases:list", (_event, query, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.purchases.list(optionalQuery(query));
  });
  ipcMain.handle("repositories:purchases:getComplete", (_event, id, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.purchases.getComplete(requireId(id));
  });
  ipcMain.handle("repositories:purchases:confirm", (_event, purchase, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.purchases.confirmPurchase(assertPlainObject(purchase, "purchase"));
  });
  ipcMain.handle("repositories:purchases:checkDuplicate", (_event, purchase, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.purchases.checkDuplicate(assertPlainObject(purchase, "purchase"));
  });
  ipcMain.handle("repositories:stockMovements:list", (_event, query, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.stockMovements.list(optionalQuery(query));
  });
  ipcMain.handle("repositories:suppliers:list", (_event, query, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.suppliers.list(optionalQuery(query));
  });
  ipcMain.handle("repositories:suppliers:count", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.suppliers.count();
  });
  ipcMain.handle("repositories:suppliers:get", (_event, id, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.suppliers.get(requireId(id));
  });
  ipcMain.handle("repositories:suppliers:save", (_event, supplier, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.suppliers.saveSupplier(assertPlainObject(supplier, "supplier"));
  });
  ipcMain.handle("repositories:suppliers:activate", (_event, id, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.suppliers.activateSupplier(requireId(id));
  });
  ipcMain.handle("repositories:suppliers:deactivate", (_event, id, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.suppliers.deactivateSupplier(requireId(id));
  });
  ipcMain.handle("repositories:suppliers:history", (_event, id, ...extra) => {
    assertNoExtraArgs(extra);
    const { repositories } = context();
    return repositories.suppliers.history(requireId(id));
  });
  ipcMain.handle("migration:getStatus", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.migration.getStatus();
  });
  ipcMain.handle("migration:importMasterData", (_event, payload, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.migration.importMasterData(assertPlainObject(payload, "migration payload"));
  });
  ipcMain.handle("migration:verify", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.migration.verify();
  });
  ipcMain.handle("backups:getStatus", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.backups.getStatus();
  });
  ipcMain.handle("backups:create", (_event, type, ...extra) => {
    assertNoExtraArgs(extra);
    if (type !== undefined && typeof type !== "string") throw new Error("backup type must be a string.");
    const { services } = context();
    return services.backups.create(type ?? "manual");
  });
  ipcMain.handle("backups:list", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.backups.list();
  });
  ipcMain.handle("backups:verify", (_event, name, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.backups.verify(requireId(name));
  });
  ipcMain.handle("backups:restore", (_event, id, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.backups.restore(requireId(id));
  });
  ipcMain.handle("backups:flushAutomatic", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.backups.flushAutomaticBackup();
  });
  ipcMain.handle("system:getCustomerBackupStatus", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.system.getCustomerBackupStatus();
  });
  ipcMain.handle("system:getTechnicalDiagnostics", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.system.getTechnicalDiagnostics();
  });
  ipcMain.handle("system:exportCustomerDiagnostics", async (_event, ...extra) => {
    assertNoExtraArgs(extra);
    assertExternalEffectAllowed({ temporaryTestMode: registerRepositoryIpcHandlers.temporaryTestMode === true, effect: "Exportar diagnóstico" });
    const { services } = context();
    const report = services.system.exportCustomerDiagnostics();
    const dialog = registerRepositoryIpcHandlers.dialog;
    if (!dialog?.showSaveDialog) throw new Error("No se pudo abrir el diálogo para guardar.");
    const result = await dialog.showSaveDialog({
      title: "Exportar diagnóstico",
      defaultPath: `diagnostico-copias-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: "Diagnóstico JSON", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    fs.writeFileSync(result.filePath, JSON.stringify(report, null, 2), "utf8");
    return { canceled: false, fileName: result.filePath.split(/[\\/]/).pop() };
  });
  ipcMain.handle("system:verifyIntegrity", (_event, ...extra) => {
    assertNoExtraArgs(extra);
    const { services } = context();
    return services.system.verifyIntegrity();
  });

  return context();
}
