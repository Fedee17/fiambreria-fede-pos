const { contextBridge, ipcRenderer } = require("electron");

const GENERIC_OPERATION_ERROR = "No pudimos completar la operación. Intentá nuevamente.";
const DUPLICATE_PURCHASE_MESSAGE = "Ya existe una compra de este proveedor con ese comprobante.";

function sanitizeIpcErrorMessage(error) {
  const message = String(error?.message ?? error ?? "").trim();
  if (message.includes(DUPLICATE_PURCHASE_MESSAGE)) return DUPLICATE_PURCHASE_MESSAGE;
  if (/Error invoking remote method/i.test(message)) return GENERIC_OPERATION_ERROR;
  if (/\bSQLITE_|\bUNIQUE\b|\bFOREIGN KEY\b|business\.sqlite|electron[\\/]/i.test(message)) return GENERIC_OPERATION_ERROR;
  return message || GENERIC_OPERATION_ERROR;
}

async function safeInvoke(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    throw new Error(sanitizeIpcErrorMessage(error));
  }
}

contextBridge.exposeInMainWorld("desktopAPI", {
  fiscal: {
    configuration: () => safeInvoke("fiscal:configuration"),
    preview: (input) => safeInvoke("fiscal:preview", input),
    prepare: (input) => safeInvoke("fiscal:prepare", input),
    get: (id) => safeInvoke("fiscal:get", id),
    list: () => safeInvoke("fiscal:list"),
    authorize: (id) => safeInvoke("fiscal:authorize", id),
    recover: (id) => safeInvoke("fiscal:recover", id),
    print: (id) => safeInvoke("fiscal:print", id),
  },
  database: {
    getStatus: () => safeInvoke("database:getStatus"),
  },
  repositories: {
    stock: {
      registerAdjustment: async (payload) => {
        try {
          return await ipcRenderer.invoke("repositories:stock:registerAdjustment", payload);
        } catch {
          return { ok: false, code: "INTERNAL_ERROR", error: "No pudimos confirmar el ajuste. Conservá su identificador para volver a intentarlo." };
        }
      },
    },
    products: {
      list: (query) => safeInvoke("repositories:products:list", query),
      count: () => safeInvoke("repositories:products:count"),
      get: (id) => safeInvoke("repositories:products:get", id),
      save: (product) => safeInvoke("repositories:products:save", product),
    },
    sales: {
      list: (query) => safeInvoke("repositories:sales:list", query),
      getComplete: (id) => safeInvoke("repositories:sales:getComplete", id),
    },
    purchases: {
      list: (query) => safeInvoke("repositories:purchases:list", query),
      getComplete: (id) => safeInvoke("repositories:purchases:getComplete", id),
      confirm: (purchase) => safeInvoke("repositories:purchases:confirm", purchase),
      checkDuplicate: (purchase) => safeInvoke("repositories:purchases:checkDuplicate", purchase),
    },
    stockMovements: {
      list: (query) => safeInvoke("repositories:stockMovements:list", query),
    },
    suppliers: {
      list: (query) => safeInvoke("repositories:suppliers:list", query),
      count: () => safeInvoke("repositories:suppliers:count"),
      get: (id) => safeInvoke("repositories:suppliers:get", id),
      save: (supplier) => safeInvoke("repositories:suppliers:save", supplier),
      activate: (id) => safeInvoke("repositories:suppliers:activate", id),
      deactivate: (id) => safeInvoke("repositories:suppliers:deactivate", id),
      history: (id) => safeInvoke("repositories:suppliers:history", id),
    },
  },
  migration: {
    getStatus: () => safeInvoke("migration:getStatus"),
    importMasterData: (payload) => safeInvoke("migration:importMasterData", payload),
    verify: () => safeInvoke("migration:verify"),
  },
  backups: {
    getStatus: () => safeInvoke("backups:getStatus"),
    create: (type) => safeInvoke("backups:create", type),
    list: () => safeInvoke("backups:list"),
    verify: (name) => safeInvoke("backups:verify", name),
    restore: (id) => safeInvoke("backups:restore", id),
    flushAutomatic: () => safeInvoke("backups:flushAutomatic"),
  },
  system: {
    getCustomerBackupStatus: () => safeInvoke("system:getCustomerBackupStatus"),
    getTechnicalDiagnostics: () => safeInvoke("system:getTechnicalDiagnostics"),
    exportCustomerDiagnostics: () => safeInvoke("system:exportCustomerDiagnostics"),
    verifyIntegrity: () => safeInvoke("system:verifyIntegrity"),
  },
  runtime: {
    supportMode: ipcRenderer.sendSync("runtime:getSupportMode"),
    isTemporaryTestMode: ipcRenderer.sendSync("runtime:getTemporaryTestMode"),
    isIsolatedTestProfile: ipcRenderer.sendSync("runtime:getIsolatedTestProfile"),
    dropsAdjustmentResponse: ipcRenderer.sendSync("runtime:getDropAdjustmentResponse"),
  },
});
