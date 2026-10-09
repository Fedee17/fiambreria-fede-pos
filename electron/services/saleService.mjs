import {
  centsToMoney,
  microsToCost,
  lineSubtotalCents,
  milliToQuantity,
  moneyToCents,
  nowIso,
  quantityToMilli,
  runInTransaction,
} from "../database/valueConverters.mjs";

const paymentMethods = new Set(["cash", "transfer", "debit", "credit", "qr"]);

function normalizePayment(payment, saleId, index) {
  if (!paymentMethods.has(payment.method)) throw new Error("Invalid payment method.");
  return {
    id: payment.id ?? `${saleId}-payment-${index + 1}`,
    method: payment.method,
    amount: payment.amount,
    discount: payment.discount ?? 0,
    surcharge: payment.surcharge ?? 0,
    reference: payment.reference,
  };
}

export function createSaleService(database, repositories) {
  return {
    createOpenSale(sale) {
      return runInTransaction(database, () => {
        const owner = repositories.owners.ensureByName(sale.ownerName ?? sale.owner);
        return repositories.sales.upsertSale({
          ...sale,
          ownerId: owner.id,
          ownerName: owner.name,
          status: "open",
          openedAt: sale.openedAt ?? nowIso(),
        });
      });
    },
    finalizeCommercialSale(payload, options = {}) {
      if (!payload?.idempotencyKey) throw new Error("idempotencyKey is required.");
      return runInTransaction(database, () => {
        const existing = repositories.sales.getByIdempotencyKey(payload.idempotencyKey);
        if (existing) return { duplicate: true, sale: repositories.sales.getComplete(existing.id) };

        const owner = repositories.owners.ensureByName(payload.ownerName ?? payload.owner);
        const chargedAt = payload.chargedAt ?? nowIso();
        const items = payload.items.map((item, index) => {
          const product = repositories.products.getRow(item.productId);
          if (!product) throw new Error(`Product not found: ${item.productId}`);
          const quantityMilli = quantityToMilli(item.quantity, "saleItem.quantity");
          const unitPriceCents = moneyToCents(item.unitPrice, "saleItem.unitPrice");
          const subtotalCents = lineSubtotalCents(quantityMilli, unitPriceCents);
          const discountCents = moneyToCents(item.discount ?? 0, "saleItem.discount");
          const totalCents = item.total == null ? Math.max(0, subtotalCents - discountCents) : moneyToCents(item.total, "saleItem.total");
          return {
            id: item.id ?? `${payload.id}-item-${index + 1}`,
            productId: product.id,
            internalCode: product.internal_code,
            barcode: product.barcode,
            name: product.name,
            unitType: product.unit_type,
            quantity: milliToQuantity(quantityMilli),
            unitPrice: centsToMoney(unitPriceCents),
            averageCostMicros: product.average_cost_micros,
            subtotal: centsToMoney(subtotalCents),
            discount: centsToMoney(discountCents),
            total: centsToMoney(totalCents),
          };
        });
        const subtotal = items.reduce((sum, item) => sum + moneyToCents(item.subtotal, "item.subtotal"), 0);
        const discount = moneyToCents(payload.discount ?? 0, "sale.discount");
        const surcharge = moneyToCents(payload.surcharge ?? 0, "sale.surcharge");
        const total = payload.total == null ? Math.max(0, subtotal - discount + surcharge) : moneyToCents(payload.total, "sale.total");
        repositories.sales.upsertSale({
          id: payload.id,
          visibleNumber: payload.visibleNumber,
          reference: payload.reference,
          ownerId: owner.id,
          ownerName: owner.name,
          status: "finalized",
          finalizationPath: payload.finalizationPath,
          subtotal: centsToMoney(subtotal),
          discount: centsToMoney(discount),
          surcharge: centsToMoney(surcharge),
          total: centsToMoney(total),
          openedAt: payload.openedAt ?? chargedAt,
          chargedAt,
          idempotencyKey: payload.idempotencyKey,
          fiscalStatus: payload.fiscalStatus ?? "pending",
        });
        repositories.sales.replaceItems(payload.id, items);
        repositories.sales.replacePayments(payload.id, payload.payments.map((payment, index) => normalizePayment(payment, payload.id, index)));

        for (const item of items) {
          const product = repositories.products.getRow(item.productId);
          if (!product?.controls_stock) continue;
          const quantityMilli = quantityToMilli(item.quantity, "saleItem.quantity");
          const stockBefore = product.stock_quantity_milli ?? 0;
          const stockAfter = stockBefore - quantityMilli;
          repositories.products.setStockAndCost(product.id, stockAfter, product.average_cost_micros);
          repositories.stockMovements.insert({
            id: `${payload.id}-stock-${item.id}`,
            productId: product.id,
            productCode: product.internal_code,
            productName: product.name,
            type: "Venta",
            quantity: -milliToQuantity(quantityMilli),
            stockBefore: milliToQuantity(stockBefore),
            stockAfter: milliToQuantity(stockAfter),
            reason: `Venta ${payload.visibleNumber ?? payload.id}`,
            origin: "sale",
            sourceDocumentId: payload.id,
            ownerId: owner.id,
            owner: owner.name,
            averageCost: microsToCost(product.average_cost_micros),
          });
        }

        if (options.simulateFailureAfterStock) throw new Error("Simulated sale failure.");
        return { duplicate: false, sale: repositories.sales.getComplete(payload.id) };
      });
    },
  };
}
