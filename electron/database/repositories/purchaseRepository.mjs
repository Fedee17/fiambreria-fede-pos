import { basisPointsToGainPercent, preparedOnUse, centsToMoney, microsToCost, milliToQuantity, nowIso, optionalString, requireString } from "../valueConverters.mjs";

function rowToPurchase(row) {
  if (!row) return null;
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key ?? "",
    supplier: row.supplier,
    supplierId: row.supplier_id,
    supplierNameSnapshot: row.supplier_name_snapshot ?? row.supplier,
    date: row.document_date ?? row.created_at,
    documentDate: row.document_date ?? row.created_at,
    docType: row.document_type_code ?? row.document_type,
    documentTypeCode: row.document_type_code ?? row.document_type,
    documentTypeLabel: row.document_type_label ?? row.document_type,
    point: row.point_of_sale_normalized ?? row.point,
    pointOfSaleNormalized: row.point_of_sale_normalized,
    number: row.document_number_normalized ?? row.number,
    documentNumberNormalized: row.document_number_normalized,
    externalReference: row.external_reference ?? row.reference,
    otherDescription: row.other_description ?? "",
    reference: row.reference,
    ownerId: row.owner_id,
    owner: row.owner_name_snapshot,
    status: row.status,
    total: centsToMoney(row.total_cents),
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at,
    updatedAt: row.updated_at,
  };
}

function rowToPurchaseItem(row) {
  return {
    id: row.id,
    purchaseId: row.purchase_id,
    productId: row.product_id,
    internalCode: row.product_internal_code_snapshot,
    productCode: row.product_internal_code_snapshot,
    productName: row.product_name_snapshot,
    unitType: row.unit_type,
    qty: milliToQuantity(row.quantity_milli),
    quantity: milliToQuantity(row.quantity_milli),
    cost: microsToCost(row.unit_cost_micros),
    unitCost: microsToCost(row.unit_cost_micros),
    discount: centsToMoney(row.discount_cents),
    note: row.note,
    subtotal: centsToMoney(row.subtotal_cents),
    effectiveTotal: centsToMoney(row.effective_total_cents),
    effectiveUnitCost: microsToCost(row.effective_unit_cost_micros),
    gainPercent: basisPointsToGainPercent(row.gain_percent_basis_points),
    salePriceBefore: centsToMoney(row.sale_price_before_cents),
    salePriceAfter: centsToMoney(row.sale_price_after_cents),
    salePriceAutoUpdated: row.sale_price_auto_updated === null || row.sale_price_auto_updated === undefined ? null : row.sale_price_auto_updated === 1,
    averageCostBefore: microsToCost(row.average_cost_before_micros),
    averageCostAfter: microsToCost(row.average_cost_after_micros),
    stockBefore: milliToQuantity(row.stock_before_milli),
    stockAfter: milliToQuantity(row.stock_after_milli),
    stockMovementId: row.stock_movement_id,
  };
}

export function createPurchaseRepository(database) {
  const getById = preparedOnUse(database, "SELECT * FROM purchases WHERE id = ?");
  return {
    list({ status = "confirmed", search = "", limit = 200 } = {}) {
      const cleanSearch = String(search ?? "").trim();
      const params = [];
      const where = [];
      if (status) {
        where.push("p.status = ?");
        params.push(status);
      }
      if (cleanSearch) {
        const clean = `%${cleanSearch}%`;
        where.push(`(
          p.supplier_name_snapshot LIKE ?
          OR p.supplier LIKE ?
          OR COALESCE(p.point_of_sale_normalized, '') || '-' || COALESCE(p.document_number_normalized, '') LIKE ?
          OR COALESCE(p.external_reference, '') LIKE ?
          OR EXISTS (SELECT 1 FROM purchase_items pi WHERE pi.purchase_id = p.id AND pi.product_name_snapshot LIKE ?)
        )`);
        params.push(clean, clean, clean, clean, clean);
      }
      params.push(limit);
      const rows = database.prepare(`
        SELECT p.*, (SELECT COUNT(*) FROM purchase_items pi WHERE pi.purchase_id = p.id) AS items_count
        FROM purchases p
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY COALESCE(p.confirmed_at, p.created_at) DESC
        LIMIT ?
      `).all(...params);
      return rows.map((row) => ({ ...rowToPurchase(row), itemsCount: row.items_count }));
    },
    get(id) {
      return rowToPurchase(getById.get(requireString(id, "purchase.id")));
    },
    getById(id) {
      return this.get(id);
    },
    getByIdempotencyKey(key) {
      const clean = optionalString(key);
      if (!clean) return null;
      return rowToPurchase(database.prepare("SELECT * FROM purchases WHERE idempotency_key = ?").get(clean));
    },
    findDuplicate({ supplierId, documentTypeCode, pointOfSaleNormalized, documentNumberNormalized, externalReference }) {
      return rowToPurchase(database.prepare(`
        SELECT * FROM purchases
        WHERE status = 'confirmed'
          AND supplier_id = ?
          AND document_type_code = ?
          AND COALESCE(point_of_sale_normalized, '') = COALESCE(?, '')
          AND COALESCE(document_number_normalized, '') = COALESCE(?, '')
          AND COALESCE(external_reference, '') = COALESCE(?, '')
        LIMIT 1
      `).get(
        requireString(supplierId, "purchase.supplierId"),
        requireString(documentTypeCode, "purchase.documentTypeCode"),
        optionalString(pointOfSaleNormalized),
        optionalString(documentNumberNormalized),
        optionalString(externalReference),
      ));
    },
    getComplete(id) {
      const purchase = this.get(id);
      if (!purchase) return null;
      const items = database.prepare("SELECT * FROM purchase_items WHERE purchase_id = ? ORDER BY rowid").all(id).map(rowToPurchaseItem);
      return { ...purchase, items };
    },
    insertConfirmedPurchase(purchase) {
      const at = nowIso();
      database.prepare(`
        INSERT INTO purchases (
          id, idempotency_key, supplier, supplier_id, supplier_name_snapshot, document_date,
          document_type, document_type_code, document_type_label, point, number,
          point_of_sale_normalized, document_number_normalized, external_reference, other_description,
          reference, owner_id, owner_name_snapshot, status, total_cents, created_at, confirmed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?)
      `).run(
        requireString(purchase.id, "purchase.id"),
        requireString(purchase.idempotencyKey, "purchase.idempotencyKey"),
        requireString(purchase.supplierNameSnapshot, "purchase.supplierNameSnapshot"),
        requireString(purchase.supplierId, "purchase.supplierId"),
        requireString(purchase.supplierNameSnapshot, "purchase.supplierNameSnapshot"),
        requireString(purchase.documentDate, "purchase.documentDate"),
        requireString(purchase.documentTypeLabel, "purchase.documentTypeLabel"),
        requireString(purchase.documentTypeCode, "purchase.documentTypeCode"),
        requireString(purchase.documentTypeLabel, "purchase.documentTypeLabel"),
        optionalString(purchase.pointOfSaleNormalized),
        optionalString(purchase.documentNumberNormalized),
        optionalString(purchase.pointOfSaleNormalized),
        optionalString(purchase.documentNumberNormalized),
        optionalString(purchase.externalReference),
        optionalString(purchase.otherDescription),
        optionalString(purchase.note ?? purchase.reference),
        optionalString(purchase.ownerId),
        optionalString(purchase.owner),
        purchase.totalCents,
        purchase.createdAt ?? at,
        purchase.confirmedAt ?? at,
        at,
      );
      return this.get(purchase.id);
    },
    insertItem(item) {
      database.prepare(`
        INSERT INTO purchase_items (
          id, purchase_id, product_id, product_internal_code_snapshot, product_name_snapshot,
          unit_type, quantity_milli, unit_cost_micros, discount_cents, note, subtotal_cents,
          effective_total_cents, effective_unit_cost_micros, gain_percent_basis_points,
          sale_price_before_cents, sale_price_after_cents, sale_price_auto_updated,
          average_cost_before_micros, average_cost_after_micros, stock_before_milli, stock_after_milli,
          stock_movement_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        requireString(item.id, "purchaseItem.id"),
        requireString(item.purchaseId, "purchaseItem.purchaseId"),
        requireString(item.productId, "purchaseItem.productId"),
        requireString(item.internalCode, "purchaseItem.internalCode"),
        requireString(item.productName, "purchaseItem.productName"),
        requireString(item.unitType, "purchaseItem.unitType"),
        item.quantityMilli,
        item.unitCostMicros,
        item.discountCents,
        optionalString(item.note),
        item.subtotalCents,
        item.effectiveTotalCents,
        item.effectiveUnitCostMicros,
        item.gainPercentBasisPoints,
        item.salePriceBeforeCents,
        item.salePriceAfterCents,
        item.salePriceAutoUpdated == null ? null : (item.salePriceAutoUpdated ? 1 : 0),
        item.averageCostBeforeMicros,
        item.averageCostAfterMicros,
        item.stockBeforeMilli,
        item.stockAfterMilli,
        optionalString(item.stockMovementId),
      );
    },
    linkItemMovement(itemId, movementId) {
      database.prepare("UPDATE purchase_items SET stock_movement_id = ? WHERE id = ?").run(requireString(movementId, "movement.id"), requireString(itemId, "purchaseItem.id"));
    },
  };
}
