import { costToMicros, milliToQuantity, microsToCost, nowIso, optionalString, quantityToMilli, requireString } from "../valueConverters.mjs";

function rowToMovement(row) {
  if (!row) return null;
  return {
    id: row.id,
    productId: row.product_id,
    productCode: row.product_internal_code_snapshot,
    productName: row.product_name_snapshot,
    type: row.type,
    quantity: milliToQuantity(row.quantity_milli),
    stockBefore: milliToQuantity(row.stock_before_milli),
    stockAfter: milliToQuantity(row.stock_after_milli),
    reason: row.reason,
    note: row.reason,
    origin: row.origin,
    sourceDocumentId: row.source_document_id,
    ownerId: row.owner_id,
    owner: row.owner_name_snapshot,
    supplierId: row.supplier_id,
    supplierNameSnapshot: row.supplier_name_snapshot,
    documentSnapshot: row.document_snapshot,
    averageCost: microsToCost(row.average_cost_micros),
    unitCost: microsToCost(row.unit_cost_micros),
    at: row.created_at,
  };
}

export function createStockMovementRepository(database) {
  return {
    insert(movement) {
      const id = optionalString(movement.id) ?? `movement-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      database.prepare(`
        INSERT INTO stock_movements (
          id, product_id, product_internal_code_snapshot, product_name_snapshot, type, quantity_milli,
          stock_before_milli, stock_after_milli, reason, origin, source_document_id, owner_id,
          owner_name_snapshot, supplier_id, supplier_name_snapshot, document_snapshot,
          average_cost_micros, unit_cost_micros, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        requireString(movement.productId, "movement.productId"),
        requireString(movement.productCode, "movement.productCode"),
        requireString(movement.productName, "movement.productName"),
        requireString(movement.type, "movement.type"),
        quantityToMilli(movement.quantity, "movement.quantity", { allowNegative: true }),
        quantityToMilli(movement.stockBefore, "movement.stockBefore", { allowNegative: true }),
        quantityToMilli(movement.stockAfter, "movement.stockAfter", { allowNegative: true }),
        optionalString(movement.reason),
        requireString(movement.origin, "movement.origin"),
        optionalString(movement.sourceDocumentId),
        optionalString(movement.ownerId),
        optionalString(movement.owner),
        optionalString(movement.supplierId),
        optionalString(movement.supplierNameSnapshot),
        optionalString(movement.documentSnapshot),
        costToMicros(movement.averageCost ?? 0, "movement.averageCost"),
        costToMicros(movement.unitCost, "movement.unitCost"),
        movement.at ?? nowIso(),
      );
      return this.get(id);
    },
    list({ productId, limit = 200 } = {}) {
      const rows = productId
        ? database.prepare("SELECT * FROM stock_movements WHERE product_id = ? ORDER BY created_at DESC LIMIT ?").all(productId, limit)
        : database.prepare("SELECT * FROM stock_movements ORDER BY created_at DESC LIMIT ?").all(limit);
      return rows.map(rowToMovement);
    },
    get(id) {
      return rowToMovement(database.prepare("SELECT * FROM stock_movements WHERE id = ?").get(requireString(id, "movement.id")));
    },
  };
}
