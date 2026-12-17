import { inventorySeed } from "./inventorySeed.example.js";
import {
  createProductFromDraft,
  createSupplierFromDraft,
  loadInventory,
  loadSuppliers,
  normalizeText,
  saveInventory,
  saveSuppliers,
  STORAGE_KEY,
  SUPPLIERS_KEY,
  updateProduct,
  upsertSupplier,
  withSupplierSearch,
} from "./inventoryStore.js";

export function isDesktopRuntime() {
  return typeof window !== "undefined" && Boolean(window.desktopAPI?.repositories?.products);
}

function productSearch(product) {
  return {
    ...product,
    barcode: product.barcode ?? "",
    active: product.active ?? true,
    searchText: normalizeText(`${product.internalCode} ${product.barcode ?? ""} ${product.name} ${product.category ?? ""}`),
  };
}

function readJson(key, fallback) {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function getLegacyMasterDataForMigration() {
  const rawProducts = typeof window === "undefined" ? null : window.localStorage.getItem(STORAGE_KEY);
  const rawSuppliers = typeof window === "undefined" ? null : window.localStorage.getItem(SUPPLIERS_KEY);
  const savedProducts = readJson(STORAGE_KEY, null);
  const products = Array.isArray(savedProducts) && savedProducts.length >= inventorySeed.length
    ? savedProducts.map((product, index) => productSearch(index < inventorySeed.length ? { ...inventorySeed[index], ...product } : product))
    : inventorySeed.map(productSearch);
  const savedSuppliers = readJson(SUPPLIERS_KEY, []);
  const suppliers = Array.isArray(savedSuppliers) ? savedSuppliers.map(withSupplierSearch) : [];
  return {
    products,
    suppliers,
    legacyLocalStorage: {
      [STORAGE_KEY]: rawProducts,
      [SUPPLIERS_KEY]: rawSuppliers,
    },
  };
}

export function createBrowserMasterDataSource() {
  return {
    kind: "browser",
    async bootstrap() {
      return { products: loadInventory(), suppliers: loadSuppliers(), diagnostics: null };
    },
    async saveProduct(product, products) {
      const saved = product.id ? productSearch(product) : createProductFromDraft(product, products);
      const next = products.some((item) => item.id === saved.id) ? updateProduct(products, saved.id, saved) : [saved, ...products];
      saveInventory(next);
      return saved;
    },
    async saveSupplier(supplier, suppliers) {
      const existing = suppliers.find((item) => item.id === supplier.id);
      const saved = createSupplierFromDraft({ ...supplier, createdAt: existing?.createdAt }, suppliers);
      saveSuppliers(upsertSupplier(suppliers, saved));
      return saved;
    },
    async setSupplierActive(supplier, active) {
      return withSupplierSearch({ ...supplier, active, updatedAt: new Date().toISOString() });
    },
    purchases: null,
    stockMovements: null,
  };
}

export function createDesktopMasterDataSource() {
  const api = window.desktopAPI;
  const assertTemporaryFixtures = (products) => {
    if (api.runtime?.isTemporaryTestMode !== true) return;
    const invalid = products.filter((product) => !String(product.internalCode ?? "").startsWith("TEST-"));
    if (invalid.length) throw new Error("Modo de prueba bloqueado: el catálogo temporal recibió productos no TEST.");
  };
  return {
    kind: "desktop",
    async bootstrap() {
      const [products, suppliers, purchases, movements, diagnostics] = await Promise.all([
        api.repositories.products.list({ includeInactive: true }),
        api.repositories.suppliers.list({ includeInactive: true }),
        api.repositories.purchases.list({ status: "confirmed", limit: 200 }),
        api.repositories.stockMovements.list({ limit: 500 }),
        api.system.getCustomerBackupStatus(),
      ]);
      assertTemporaryFixtures(products);
      return { products: products.map(productSearch), suppliers: suppliers.map(withSupplierSearch), purchases, movements, diagnostics };
    },
    async saveProduct(product) {
      const saved = await api.repositories.products.save(product);
      return productSearch(saved);
    },
    async saveSupplier(supplier) {
      const saved = await api.repositories.suppliers.save(supplier);
      return withSupplierSearch(saved);
    },
    async setSupplierActive(supplier, active) {
      const saved = active
        ? await api.repositories.suppliers.activate(supplier.id)
        : await api.repositories.suppliers.deactivate(supplier.id);
      return withSupplierSearch(saved);
    },
    purchases: {
      list: (query) => api.repositories.purchases.list(query),
      getComplete: (id) => api.repositories.purchases.getComplete(id),
      confirm: (purchase) => api.repositories.purchases.confirm(purchase),
      checkDuplicate: (purchase) => api.repositories.purchases.checkDuplicate(purchase),
    },
    stockMovements: {
      list: (query) => api.repositories.stockMovements.list(query),
    },
    // Botón 2: the main process persists sale, payment and stock atomically; then we reload
    // the catalog and movements from SQLite so the screen shows exactly what was saved.
    async finalizeInternalSale(sale) {
      const result = await api.repositories.sales.finalizeInternal(sale);
      const [products, movements] = await Promise.all([
        api.repositories.products.list({ includeInactive: true }),
        api.repositories.stockMovements.list({ limit: 500 }),
      ]);
      return { ...result, products: products.map(productSearch), movements };
    },
    diagnostics: () => api.system.getCustomerBackupStatus(),
    technicalDiagnostics: () => api.system.getTechnicalDiagnostics(),
    exportCustomerDiagnostics: () => api.system.exportCustomerDiagnostics(),
    createBackup: (type) => api.backups.create(type),
    listBackups: async () => (await api.system.getCustomerBackupStatus()).backups,
    verifyBackup: (name) => api.backups.verify(name),
    restoreBackup: (id) => api.backups.restore(id),
    verifyIntegrity: () => api.system.verifyIntegrity(),
  };
}

export function createMasterDataSource() {
  return isDesktopRuntime() ? createDesktopMasterDataSource() : createBrowserMasterDataSource();
}
