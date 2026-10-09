import { centsToMoney, milliToQuantity, microsToCost, moneyToCents, nowIso, optionalString, quantityToMilli, requireString } from "../valueConverters.mjs";

function rowToSale(row) {
  if (!row) return null;
  return {
    id: row.id,
    visibleNumber: row.visible_number,
    reference: row.reference,
    ownerId: row.owner_id,
    owner: row.owner_name_snapshot,
    status: row.status,
    finalizationPath: row.finalization_path,
    subtotal: centsToMoney(row.subtotal_cents),
    discount: centsToMoney(row.discount_cents),
    surcharge: centsToMoney(row.surcharge_cents),
    total: centsToMoney(row.total_cents),
    openedAt: row.opened_at,
    chargedAt: row.charged_at,
    idempotencyKey: row.idempotency_key,
    fiscalStatus: row.fiscal_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToSaleItem(row) {
  return {
    id: row.id,
    saleId: row.sale_id,
    lineIndex: row.line_index,
    productId: row.product_id,
    internalCode: row.product_internal_code_snapshot,
    barcode: row.product_barcode_snapshot ?? "",
    name: row.product_name_snapshot,
    unitType: row.unit_type,
    quantity: milliToQuantity(row.quantity_milli),
    unitPrice: centsToMoney(row.unit_price_cents),
    averageCost: microsToCost(row.average_cost_micros),
    subtotal: centsToMoney(row.subtotal_cents),
    discount: centsToMoney(row.discount_cents),
    total: centsToMoney(row.total_cents),
  };
}

function rowToPayment(row) {
  return {
    id: row.id,
    saleId: row.sale_id,
    method: row.method,
    amount: centsToMoney(row.amount_cents),
    discount: centsToMoney(row.discount_cents),
    surcharge: centsToMoney(row.surcharge_cents),
    reference: row.reference,
    createdAt: row.created_at,
  };
}

export function createSaleRepository(database) {
  return {
    list({ status, limit = 200 } = {}) {
      const rows = status
        ? database.prepare("SELECT * FROM sales WHERE status = ? ORDER BY opened_at DESC LIMIT ?").all(status, limit)
        : database.prepare("SELECT * FROM sales ORDER BY opened_at DESC LIMIT ?").all(limit);
      return rows.map(rowToSale);
    },
    get(id) {
      return rowToSale(database.prepare("SELECT * FROM sales WHERE id = ?").get(requireString(id, "sale.id")));
    },
    getByIdempotencyKey(key) {
      const clean = optionalString(key);
      return clean ? rowToSale(database.prepare("SELECT * FROM sales WHERE idempotency_key = ?").get(clean)) : null;
    },
    getComplete(id) {
      const sale = this.get(id);
      if (!sale) return null;
      const items = database.prepare("SELECT * FROM sale_items WHERE sale_id = ? ORDER BY line_index").all(id).map(rowToSaleItem);
      const payments = database.prepare("SELECT * FROM sale_payments WHERE sale_id = ? ORDER BY created_at, id").all(id).map(rowToPayment);
      return { ...sale, items, payments };
    },
    upsertSale(sale) {
      const at = nowIso();
      database.prepare(`
        INSERT INTO sales (
          id, visible_number, reference, owner_id, owner_name_snapshot, status, finalization_path,
          subtotal_cents, discount_cents, surcharge_cents, total_cents, opened_at, charged_at,
          idempotency_key, fiscal_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          visible_number = excluded.visible_number,
          reference = excluded.reference,
          owner_id = excluded.owner_id,
          owner_name_snapshot = excluded.owner_name_snapshot,
          status = excluded.status,
          finalization_path = excluded.finalization_path,
          subtotal_cents = excluded.subtotal_cents,
          discount_cents = excluded.discount_cents,
          surcharge_cents = excluded.surcharge_cents,
          total_cents = excluded.total_cents,
          charged_at = excluded.charged_at,
          idempotency_key = excluded.idempotency_key,
          fiscal_status = excluded.fiscal_status,
          updated_at = excluded.updated_at
      `).run(
        requireString(sale.id, "sale.id"),
        optionalString(sale.visibleNumber),
        optionalString(sale.reference),
        requireString(sale.ownerId, "sale.ownerId"),
        requireString(sale.ownerName ?? sale.owner, "sale.owner"),
        sale.status ?? "open",
        optionalString(sale.finalizationPath),
        moneyToCents(sale.subtotal ?? 0, "sale.subtotal"),
        moneyToCents(sale.discount ?? 0, "sale.discount"),
        moneyToCents(sale.surcharge ?? 0, "sale.surcharge"),
        moneyToCents(sale.total ?? 0, "sale.total"),
        sale.openedAt ?? at,
        sale.chargedAt ?? null,
        optionalString(sale.idempotencyKey),
        optionalString(sale.fiscalStatus),
        sale.createdAt ?? at,
        at,
      );
      return this.get(sale.id);
    },
    replaceItems(saleId, items) {
      database.prepare("DELETE FROM sale_items WHERE sale_id = ?").run(requireString(saleId, "sale.id"));
      const insert = database.prepare(`
        INSERT INTO sale_items (
          id, sale_id, line_index, product_id, product_internal_code_snapshot, product_barcode_snapshot,
          product_name_snapshot, unit_type, quantity_milli, unit_price_cents, average_cost_micros,
          subtotal_cents, discount_cents, total_cents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      items.forEach((item, index) => insert.run(
        requireString(item.id ?? `${saleId}-item-${index + 1}`, "saleItem.id"),
        saleId,
        item.lineIndex ?? index,
        optionalString(item.productId),
        requireString(item.internalCode, "saleItem.internalCode"),
        optionalString(item.barcode),
        requireString(item.name, "saleItem.name"),
        requireString(item.unitType, "saleItem.unitType"),
        quantityToMilli(item.quantity, "saleItem.quantity"),
        moneyToCents(item.unitPrice, "saleItem.unitPrice"),
        Math.round(Number(item.averageCostMicros ?? 0)),
        moneyToCents(item.subtotal, "saleItem.subtotal"),
        moneyToCents(item.discount ?? 0, "saleItem.discount"),
        moneyToCents(item.total, "saleItem.total"),
      ));
    },
    replacePayments(saleId, payments) {
      database.prepare("DELETE FROM sale_payments WHERE sale_id = ?").run(requireString(saleId, "sale.id"));
      const insert = database.prepare(`
        INSERT INTO sale_payments (id, sale_id, method, amount_cents, discount_cents, surcharge_cents, reference, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      payments.forEach((payment, index) => insert.run(
        requireString(payment.id ?? `${saleId}-payment-${index + 1}`, "payment.id"),
        saleId,
        requireString(payment.method, "payment.method"),
        moneyToCents(payment.amount, "payment.amount"),
        moneyToCents(payment.discount ?? 0, "payment.discount"),
        moneyToCents(payment.surcharge ?? 0, "payment.surcharge"),
        optionalString(payment.reference),
        payment.createdAt ?? nowIso(),
      ));
    },
  };
}
