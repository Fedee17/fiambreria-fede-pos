import { inventorySeed } from "./inventorySeed.example.js";

export const STORAGE_KEY = "pos-fiambreria.inventory.v1";
export const MOVEMENTS_KEY = "pos-fiambreria.stock-movements.v1";
export const PURCHASES_KEY = "pos-fiambreria.purchases.v1";
export const SUPPLIERS_KEY = "pos-fiambreria.suppliers.v1";
const MAX_MOVEMENTS = 500;

export const unitLabels = { unit: "Unidad", kg: "Kilogramo", variable: "Importe variable" };

export const adjustmentTypes = [
  { key: "initial", label: "Carga inicial", direction: "in" },
  { key: "correction_in", label: "Corrección positiva", direction: "in" },
  { key: "correction_out", label: "Corrección negativa", direction: "out" },
  { key: "waste", label: "Merma o vencimiento", direction: "out" },
  { key: "own_use", label: "Consumo propio", direction: "out" },
  { key: "breakage", label: "Rotura", direction: "out" },
  { key: "shortage", label: "Faltante", direction: "out" },
  { key: "customer_return", label: "Devolución de cliente", direction: "in" },
  { key: "supplier_return", label: "Devolución a proveedor", direction: "out" },
];

export const normalizeText = (value) =>
  String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

export const parseMoneyValue = (value) => {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(String(value).replace(/\./g, "").replace(",", "."));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

export const parseGainPercentValue = (value) => {
  if (value === "" || value === null || value === undefined) return null;
  const text = String(value).trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

export function calculateSalePriceFromCostAndGain(cost, gainPercent) {
  if (cost === null || cost === undefined || gainPercent === null || gainPercent === undefined) return null;
  const costMicros = Math.round(Number(cost) * 1_000_000);
  const gainBasisPoints = Math.round(Number(gainPercent) * 100);
  if (!Number.isSafeInteger(costMicros) || !Number.isSafeInteger(gainBasisPoints) || costMicros < 0 || gainBasisPoints < 0) return null;
  return Math.round((costMicros * (10_000 + gainBasisPoints)) / 10_000 / 10_000) / 100;
}

export const parseQuantityValue = (value, unitType) => {
  const parsed = Number(String(value).replace(",", "."));
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return unitType === "unit" ? (Number.isInteger(parsed) ? parsed : null) : parsed;
};

export const roundStock = (value) => Number((Number(value) || 0).toFixed(3));
export const roundCost = (value) => Number((Number(value) || 0).toFixed(6));

export function calculateWeightedAverage(stockBefore, averageCostBefore, quantity, purchaseCost) {
  if (stockBefore <= 0) return roundCost(purchaseCost);
  return roundCost(((stockBefore * averageCostBefore) + (quantity * purchaseCost)) / (stockBefore + quantity));
}

export function nextInternalCode(products) {
  const max = products.reduce((current, product) => {
    const code = Number(product.internalCode);
    return Number.isInteger(code) ? Math.max(current, code) : current;
  }, 0);
  return String(max + 1);
}

const withSearch = (product) => ({
  ...product,
  active: product.active ?? true,
  stockMin: product.stockMin ?? null,
  costPendingReview: product.costPendingReview ?? !product.isGeneric,
  searchText: normalizeText(`${product.internalCode} ${product.barcode} ${product.name} ${product.category}`),
});

export const normalizeCuit = (value) => String(value ?? "").replace(/\D/g, "");

export function isValidCuit(value) {
  const cuit = normalizeCuit(value);
  if (!/^\d{11}$/.test(cuit)) return false;
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((total, weight, index) => total + Number(cuit[index]) * weight, 0);
  const mod = 11 - (sum % 11);
  const digit = mod === 11 ? 0 : mod === 10 ? 9 : mod;
  return digit === Number(cuit[10]);
}

const supplierSearchText = (supplier) => normalizeText(`${supplier.name} ${supplier.legalName} ${supplier.cuit} ${supplier.phone} ${supplier.contactName}`);

export const withSupplierSearch = (supplier) => ({
  ...supplier,
  name: String(supplier.name ?? "").trim(),
  legalName: String(supplier.legalName ?? "").trim(),
  cuit: normalizeCuit(supplier.cuit),
  phone: String(supplier.phone ?? "").trim(),
  email: String(supplier.email ?? "").trim(),
  address: String(supplier.address ?? "").trim(),
  contactName: String(supplier.contactName ?? "").trim(),
  notes: String(supplier.notes ?? "").trim(),
  active: supplier.active !== false,
  searchText: supplierSearchText({
    ...supplier,
    cuit: normalizeCuit(supplier.cuit),
  }),
});

const readJson = (key, fallback) => {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

export function loadInventory() {
  if (typeof window === "undefined") return inventorySeed.map(withSearch);
  const saved = readJson(STORAGE_KEY, null);
  if (!Array.isArray(saved) || saved.length < inventorySeed.length) {
    const seeded = inventorySeed.map(withSearch);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded));
    return seeded;
  }
  return saved.map((product, index) => withSearch(index < inventorySeed.length ? { ...inventorySeed[index], ...product } : product));
}

export function saveInventory(products) {
  if (typeof window !== "undefined") window.localStorage.setItem(STORAGE_KEY, JSON.stringify(products));
}

export function loadMovements() {
  if (typeof window === "undefined") return [];
  return readJson(MOVEMENTS_KEY, []);
}

export function saveMovements(movements) {
  if (typeof window !== "undefined") window.localStorage.setItem(MOVEMENTS_KEY, JSON.stringify(movements.slice(0, MAX_MOVEMENTS)));
}

export function loadPurchases() {
  if (typeof window === "undefined") return [];
  return readJson(PURCHASES_KEY, []);
}

export function savePurchases(purchases) {
  if (typeof window !== "undefined") window.localStorage.setItem(PURCHASES_KEY, JSON.stringify(purchases));
}

export function loadSuppliers() {
  if (typeof window === "undefined") return [];
  const saved = readJson(SUPPLIERS_KEY, []);
  return Array.isArray(saved) ? saved.map(withSupplierSearch) : [];
}

export function saveSuppliers(suppliers) {
  if (typeof window !== "undefined") window.localStorage.setItem(SUPPLIERS_KEY, JSON.stringify(suppliers.map(withSupplierSearch)));
}

export function validateSupplierDraft(draft, suppliers, editingId = null) {
  const errors = {};
  const warnings = {};
  const name = String(draft.name ?? "").trim();
  const cuit = normalizeCuit(draft.cuit);
  const email = String(draft.email ?? "").trim();
  if (!name) errors.name = "El nombre es obligatorio.";
  if (cuit && !isValidCuit(cuit)) errors.cuit = "El CUIT debe tener 11 dígitos y dígito verificador válido.";
  if (cuit && suppliers.some((supplier) => supplier.id !== editingId && normalizeCuit(supplier.cuit) === cuit)) errors.cuit = "Ya existe un proveedor con ese CUIT.";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = "Ingresá un correo válido.";
  const cleanName = normalizeText(name);
  if (cleanName && suppliers.some((supplier) => supplier.id !== editingId && normalizeText(supplier.name) === cleanName)) {
    warnings.name = "Ya existe un proveedor con un nombre parecido. Podés guardarlo si corresponde.";
  }
  return { errors, warnings };
}

export function createSupplierFromDraft(draft, suppliers = []) {
  const now = new Date().toISOString();
  return withSupplierSearch({
    id: draft.id ?? `supplier-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name: draft.name,
    legalName: draft.legalName,
    cuit: draft.cuit,
    phone: draft.phone,
    email: draft.email,
    address: draft.address,
    contactName: draft.contactName,
    notes: draft.notes,
    active: draft.active !== false,
    createdAt: draft.createdAt ?? now,
    updatedAt: now,
  });
}

export function upsertSupplier(suppliers, draft) {
  const supplier = createSupplierFromDraft(draft, suppliers);
  return suppliers.some((item) => item.id === supplier.id)
    ? suppliers.map((item) => item.id === supplier.id ? { ...supplier, createdAt: item.createdAt ?? supplier.createdAt } : item)
    : [supplier, ...suppliers];
}

export function findSuppliers(suppliers, query, limit = 8, options = {}) {
  const clean = normalizeText(query);
  const pool = options.includeInactive ? suppliers : suppliers.filter((supplier) => supplier.active !== false);
  if (!clean) return pool.slice(0, limit);
  return pool.filter((supplier) => supplier.searchText.includes(clean) || normalizeCuit(supplier.cuit).includes(normalizeCuit(query))).slice(0, limit);
}

export function supplierDisplayName(purchase, suppliers = []) {
  if (purchase.supplierNameSnapshot) return purchase.supplierNameSnapshot;
  if (purchase.supplierId) return suppliers.find((supplier) => supplier.id === purchase.supplierId)?.name ?? purchase.supplier ?? "";
  return purchase.supplier ?? "";
}

export function createMovement(product, type, quantity, note, extra = {}) {
  return {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    at: new Date().toISOString(),
    productId: product.id,
    productCode: product.internalCode,
    productName: product.name,
    type,
    unitType: product.unitType,
    quantity,
    note,
    owner: extra.owner ?? "",
    stockBefore: extra.stockBefore,
    stockAfter: extra.stockAfter,
    averageCostBefore: extra.averageCostBefore,
    averageCostAfter: extra.averageCostAfter,
    reference: extra.reference ?? "",
    saleId: extra.saleId,
    purchaseId: extra.purchaseId,
    reason: extra.reason,
    manual: extra.manual ?? false,
    unitCost: extra.unitCost,
  };
}

export function findProducts(products, query, limit = 8, options = {}) {
  const clean = normalizeText(query);
  if (!clean) return [];
  const pool = options.includeInactive ? products : products.filter((product) => product.active !== false);
  const exact = pool.find((product) => product.internalCode === query.trim() || (product.barcode && product.barcode === query.trim()));
  if (exact) return [exact];
  return pool.filter((product) => product.searchText.includes(clean)).slice(0, limit);
}

export function updateProduct(products, productId, patch) {
  return products.map((product) => (product.id === productId ? withSearch({ ...product, ...patch }) : product));
}

export function validateProductDraft(draft, products, editingId = null) {
  const errors = {};
  const name = String(draft.name ?? "").trim();
  const internalCode = String(draft.internalCode ?? "").trim();
  const barcode = String(draft.barcode ?? "").trim();
  if (!name) errors.name = "El nombre es obligatorio.";
  if (!internalCode) errors.internalCode = "El código interno es obligatorio.";
  if (internalCode && products.some((product) => product.id !== editingId && product.internalCode === internalCode)) errors.internalCode = "Ya existe un producto con ese código.";
  if (barcode && products.some((product) => product.id !== editingId && product.barcode === barcode)) errors.barcode = "Ya existe un producto con ese código de barras.";
  if (draft.salePrice != null && draft.salePrice < 0) errors.salePrice = "No puede ser negativo.";
  if (draft.averageCost != null && draft.averageCost < 0) errors.averageCost = "No puede ser negativo.";
  if (draft.gainPercent != null && draft.gainPercent < 0) errors.gainPercent = "No puede ser negativo.";
  if (draft.stockMin != null && draft.stockMin < 0) errors.stockMin = "No puede ser negativo.";
  return errors;
}

export function createProductFromDraft(draft, products) {
  const unitType = draft.unitType || "unit";
  return withSearch({
    id: `custom-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    internalCode: String(draft.internalCode || nextInternalCode(products)).trim(),
    barcode: String(draft.barcode || "").trim(),
    name: String(draft.name || "").trim(),
    category: String(draft.category || "Sin clasificar").trim(),
    unitType,
    salePrice: draft.salePrice ?? calculateSalePriceFromCostAndGain(draft.averageCost, draft.gainPercent),
    importedCost: draft.averageCost ?? 0,
    averageCost: draft.averageCost ?? 0,
    lastPurchaseCost: draft.averageCost ?? null,
    gainPercent: draft.gainPercent ?? null,
    stock: unitType === "variable" || draft.controlsStock === false ? null : 0,
    importedStock: 0,
    controlsStock: unitType !== "variable" && draft.controlsStock !== false,
    isGeneric: unitType === "variable",
    active: draft.active !== false,
    stockMin: draft.stockMin ?? null,
    costPendingReview: draft.averageCost == null,
    sourceRow: null,
  });
}

export function upsertPurchaseItem(items, product, line) {
  const nextItem = {
    id: line.id ?? `${product.id}-${Date.now()}`,
    productId: product.id,
    productName: product.name,
    unitType: product.unitType,
    qty: line.qty,
    cost: line.cost,
    discount: line.discount ?? 0,
    gainPercent: line.gainPercent ?? product.gainPercent ?? null,
    note: line.note ?? "",
  };
  const existing = items.find((item) => item.productId === product.id);
  if (!existing) return [...items, nextItem];
  return items.map((item) => item.productId === product.id
    ? { ...item, qty: roundStock(item.qty + line.qty), cost: line.cost, discount: (item.discount || 0) + (line.discount || 0), gainPercent: line.gainPercent ?? item.gainPercent, note: line.note || item.note }
    : item);
}

export function updatePurchaseItem(items, itemId, patch) {
  return items.map((item) => (item.id === itemId ? { ...item, ...patch } : item));
}

export function removePurchaseItem(items, itemId) {
  return items.filter((item) => item.id !== itemId);
}
