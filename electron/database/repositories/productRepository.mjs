import {
  assertAllowed,
  basisPointsToGainPercent,
  booleanToInteger,
  centsToMoney,
  costToMicros,
  gainPercentToBasisPoints,
  integerToBoolean,
  microsToCost,
  milliToQuantity,
  moneyToCents,
  nowIso,
  optionalString,
  quantityToMilli,
  requireString,
} from "../valueConverters.mjs";

function normalizeText(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function rowToProduct(row) {
  if (!row) return null;
  const product = {
    id: row.id,
    internalCode: row.internal_code,
    barcode: row.barcode ?? "",
    name: row.name,
    category: row.category,
    unitType: row.unit_type,
    salePrice: centsToMoney(row.sale_price_cents),
    importedCost: microsToCost(row.imported_cost_micros),
    averageCost: microsToCost(row.average_cost_micros),
    lastPurchaseCost: microsToCost(row.last_purchase_cost_micros),
    gainPercent: basisPointsToGainPercent(row.gain_percent_basis_points),
    priceAutoUpdatedAt: row.price_auto_updated_at,
    stock: milliToQuantity(row.stock_quantity_milli),
    importedStock: milliToQuantity(row.imported_stock_quantity_milli),
    stockMin: milliToQuantity(row.stock_min_quantity_milli),
    controlsStock: integerToBoolean(row.controls_stock),
    isGeneric: integerToBoolean(row.is_generic),
    active: integerToBoolean(row.active),
    costPendingReview: integerToBoolean(row.cost_pending_review),
    sourceRow: row.source_row,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  return {
    ...product,
    searchText: normalizeText(`${product.internalCode} ${product.barcode} ${product.name} ${product.category}`),
  };
}

export function createProductRepository(database) {
  const getById = database.prepare("SELECT * FROM products WHERE id = ?");
  const historyCount = database.prepare(`
    SELECT
      (SELECT COUNT(*) FROM sale_items WHERE product_id = ?) +
      (SELECT COUNT(*) FROM purchase_items WHERE product_id = ?) +
      (SELECT COUNT(*) FROM stock_movements WHERE product_id = ?) AS count
  `);

  return {
    list({ includeInactive = false, search = "" } = {}) {
      const cleanSearch = `%${String(search ?? "").trim()}%`;
      const rows = includeInactive
        ? database.prepare("SELECT * FROM products WHERE name LIKE ? OR internal_code LIKE ? OR COALESCE(barcode, '') LIKE ? ORDER BY name").all(cleanSearch, cleanSearch, cleanSearch)
        : database.prepare("SELECT * FROM products WHERE active = 1 AND (name LIKE ? OR internal_code LIKE ? OR COALESCE(barcode, '') LIKE ?) ORDER BY name").all(cleanSearch, cleanSearch, cleanSearch);
      return rows.map(rowToProduct);
    },
    count() {
      return database.prepare("SELECT COUNT(*) AS count FROM products").get().count;
    },
    get(id) {
      return rowToProduct(getById.get(requireString(id, "product.id")));
    },
    getRow(id) {
      return getById.get(requireString(id, "product.id")) ?? null;
    },
    save(product) {
      const at = nowIso();
      const requestedId = optionalString(product.id);
      const id = requestedId ?? `product-${Date.now()}`;
      const existing = requestedId ? getById.get(requestedId) : null;
      const unitType = assertAllowed(product.unitType ?? "unit", ["unit", "kg", "variable"], "product.unitType");
      const controlsStock = unitType !== "variable" && product.controlsStock !== false;
      if (existing?.controls_stock === 1 && !controlsStock && existing.stock_quantity_milli !== 0) {
        throw new Error("Ajustá el stock a cero antes de desactivar el control de stock.");
      }
      const keptStock = existing?.controls_stock === 1 ? existing.stock_quantity_milli : null;
      const keptImportedStock = existing?.controls_stock === 1 ? existing.imported_stock_quantity_milli : null;
      const stockMilli = controlsStock ? (keptStock ?? (existing ? 0 : quantityToMilli(product.stock ?? 0, "product.stock"))) : null;
      const importedStockMilli = controlsStock ? (keptImportedStock ?? (existing ? 0 : quantityToMilli(product.importedStock ?? 0, "product.importedStock"))) : null;
      database.prepare(`
        INSERT INTO products (
          id, internal_code, barcode, name, category, unit_type, sale_price_cents,
          imported_cost_micros, average_cost_micros, last_purchase_cost_micros, gain_percent_basis_points,
          price_auto_updated_at, stock_quantity_milli, imported_stock_quantity_milli,
          stock_min_quantity_milli, controls_stock, is_generic, active, cost_pending_review, source_row, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          internal_code = excluded.internal_code,
          barcode = excluded.barcode,
          name = excluded.name,
          category = excluded.category,
          unit_type = excluded.unit_type,
          sale_price_cents = excluded.sale_price_cents,
          imported_cost_micros = excluded.imported_cost_micros,
          average_cost_micros = excluded.average_cost_micros,
          last_purchase_cost_micros = COALESCE(excluded.last_purchase_cost_micros, products.last_purchase_cost_micros),
          gain_percent_basis_points = excluded.gain_percent_basis_points,
          price_auto_updated_at = COALESCE(excluded.price_auto_updated_at, products.price_auto_updated_at),
          stock_quantity_milli = excluded.stock_quantity_milli,
          imported_stock_quantity_milli = excluded.imported_stock_quantity_milli,
          stock_min_quantity_milli = excluded.stock_min_quantity_milli,
          controls_stock = excluded.controls_stock,
          is_generic = excluded.is_generic,
          active = excluded.active,
          cost_pending_review = excluded.cost_pending_review,
          source_row = excluded.source_row,
          updated_at = excluded.updated_at
      `).run(
        id,
        requireString(product.internalCode, "product.internalCode"),
        optionalString(product.barcode),
        requireString(product.name, "product.name"),
        requireString(product.category ?? "Sin clasificar", "product.category"),
        unitType,
        moneyToCents(product.salePrice, "product.salePrice"),
        costToMicros(product.importedCost ?? product.averageCost ?? 0, "product.importedCost"),
        costToMicros(product.averageCost ?? 0, "product.averageCost"),
        costToMicros(product.lastPurchaseCost, "product.lastPurchaseCost"),
        gainPercentToBasisPoints(product.gainPercent, "product.gainPercent"),
        optionalString(product.priceAutoUpdatedAt),
        stockMilli,
        importedStockMilli,
        quantityToMilli(product.stockMin, "product.stockMin"),
        booleanToInteger(controlsStock),
        booleanToInteger(product.isGeneric || unitType === "variable"),
        booleanToInteger(product.active !== false),
        booleanToInteger(product.costPendingReview === true),
        product.sourceRow ?? null,
        product.createdAt ?? at,
        at,
      );
      return this.get(id);
    },
    setStockAndCost(id, stockMilli, averageCostMicros) {
      database.prepare("UPDATE products SET stock_quantity_milli = ?, average_cost_micros = ?, updated_at = ? WHERE id = ?")
        .run(stockMilli, averageCostMicros, nowIso(), requireString(id, "product.id"));
      return this.getRow(id);
    },
    applyPurchasePricing(id, patch) {
      database.prepare(`
        UPDATE products
        SET stock_quantity_milli = ?,
            average_cost_micros = ?,
            last_purchase_cost_micros = ?,
            gain_percent_basis_points = ?,
            sale_price_cents = ?,
            price_auto_updated_at = ?,
            cost_pending_review = 0,
            updated_at = ?
        WHERE id = ?
      `).run(
        patch.stockMilli,
        patch.averageCostMicros,
        patch.lastPurchaseCostMicros,
        patch.gainPercentBasisPoints,
        patch.salePriceCents,
        patch.priceAutoUpdatedAt,
        nowIso(),
        requireString(id, "product.id"),
      );
      return this.getRow(id);
    },
    deactivate(id) {
      const productId = requireString(id, "product.id");
      if (!getById.get(productId)) throw new Error("El producto seleccionado ya no existe.");
      const count = historyCount.get(productId, productId, productId).count;
      database.prepare("UPDATE products SET active = 0, updated_at = ? WHERE id = ?").run(nowIso(), productId);
      return { deactivated: true, hadHistory: count > 0 };
    },
  };
}
