import {
  centsToMoney,
  microsToCost,
  lineSubtotalCents,
  milliToQuantity,
  moneyToCents,
  nowIso,
  quantityToMilli,
  runInTransaction,
  sumSafeIntegers,
} from "../database/valueConverters.mjs";

const paymentMethods = new Set(["cash", "transfer", "debit", "credit", "qr"]);

function normalizePayment(payment, saleId, index) {
  if (!payment || typeof payment !== "object" || Array.isArray(payment)) throw new Error("El medio de pago no es válido.");
  if (!paymentMethods.has(payment.method)) throw new Error("El medio de pago no es válido.");
  return {
    id: payment.id ?? `${saleId}-payment-${index + 1}`,
    method: payment.method,
    amount: payment.amount,
    discount: payment.discount ?? 0,
    surcharge: payment.surcharge ?? 0,
    reference: payment.reference,
  };
}

function preparePayments(payments, saleId, subtotalCents, discountCents, surchargeCents, totalCents) {
  if (!Array.isArray(payments) || payments.length < 1 || payments.length > 2) {
    throw new Error("La venta debe tener uno o dos medios de pago.");
  }
  const normalized = payments.map((payment, index) => normalizePayment(payment, saleId, index));
  if (new Set(normalized.map((payment) => payment.method)).size !== normalized.length) {
    throw new Error("No se pueden repetir medios de pago.");
  }

  const amounts = normalized.map((payment) => ({
    amountCents: moneyToCents(payment.amount, "payment.amount"),
    discountCents: moneyToCents(payment.discount, "payment.discount"),
    surchargeCents: moneyToCents(payment.surcharge, "payment.surcharge"),
  }));
  if (amounts.some((payment) => payment.amountCents <= 0 || payment.discountCents < 0 || payment.surchargeCents < 0)) {
    throw new Error("Los importes del pago deben ser válidos y mayores que cero.");
  }
  if (amounts.some((payment) => payment.discountCents > 0 && payment.surchargeCents > 0)) {
    throw new Error("Un medio de pago no puede tener descuento y recargo a la vez.");
  }

  const amountSum = sumSafeIntegers(amounts.map((payment) => payment.amountCents), "El total pagado");
  const discountSum = sumSafeIntegers(amounts.map((payment) => payment.discountCents), "El total de descuentos");
  const surchargeSum = sumSafeIntegers(amounts.map((payment) => payment.surchargeCents), "El total de recargos");
  const baseSum = sumSafeIntegers(amounts.flatMap((payment) => [payment.amountCents, payment.discountCents, -payment.surchargeCents]), "El subtotal de los pagos");
  if (baseSum !== subtotalCents || discountSum !== discountCents || surchargeSum !== surchargeCents || amountSum !== totalCents) {
    throw new Error("Los importes del pago no coinciden con el total de la venta.");
  }
  return normalized;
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
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("La venta no es válida.");
      if (!String(payload.id ?? "").trim()) throw new Error("Falta el identificador de la venta.");
      if (!String(payload.idempotencyKey ?? "").trim()) throw new Error("Falta la clave de idempotencia de la venta.");
      if (!Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > 500) {
        throw new Error("La venta debe contener productos.");
      }
      return runInTransaction(database, () => {
        const existing = repositories.sales.getByIdempotencyKey(payload.idempotencyKey);
        if (existing) return { duplicate: true, sale: repositories.sales.getComplete(existing.id) };

        const existingSale = repositories.sales.get(payload.id);
        if (existingSale?.status === "finalized") throw new Error("La venta ya fue finalizada.");

        const owner = repositories.owners.ensureByName(payload.ownerName ?? payload.owner);
        const chargedAt = payload.chargedAt ?? nowIso();
        const items = payload.items.map((item, index) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("El producto de la venta no es válido.");
          const product = repositories.products.getRow(item.productId);
          if (!product) throw new Error("El producto seleccionado ya no existe.");
          const quantityMilli = quantityToMilli(item.quantity, "saleItem.quantity");
          if (quantityMilli <= 0) throw new Error("La cantidad vendida debe ser mayor que cero.");
          if (product.unit_type === "unit" && quantityMilli % 1000 !== 0) throw new Error("Los productos por unidad aceptan cantidades enteras.");
          const unitPriceCents = moneyToCents(item.unitPrice, "saleItem.unitPrice");
          if (unitPriceCents === null || unitPriceCents < 0) throw new Error("El precio de venta no puede ser negativo ni quedar vacío.");
          const subtotalCents = lineSubtotalCents(quantityMilli, unitPriceCents);
          const discountCents = moneyToCents(item.discount ?? 0, "saleItem.discount");
          if (discountCents < 0 || discountCents > subtotalCents) throw new Error("El descuento del producto no es válido.");
          const expectedTotalCents = subtotalCents - discountCents;
          if (item.total != null && moneyToCents(item.total, "saleItem.total") !== expectedTotalCents) {
            throw new Error("El total del producto no coincide con su cantidad y precio.");
          }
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
            total: centsToMoney(expectedTotalCents),
          };
        });
        const subtotal = sumSafeIntegers(items.map((item) => moneyToCents(item.subtotal, "item.subtotal")), "El subtotal de la venta");
        const discount = moneyToCents(payload.discount ?? 0, "sale.discount");
        const surcharge = moneyToCents(payload.surcharge ?? 0, "sale.surcharge");
        if (discount < 0 || discount > subtotal || surcharge < 0) throw new Error("El descuento o recargo de la venta no es válido.");
        const total = sumSafeIntegers([subtotal, -discount, surcharge], "El total de la venta");
        if (total <= 0) throw new Error("El total de la venta debe ser mayor que cero.");
        if (payload.subtotal != null && moneyToCents(payload.subtotal, "sale.subtotal") !== subtotal) {
          throw new Error("El subtotal de la venta no coincide con sus productos.");
        }
        if (payload.total != null && moneyToCents(payload.total, "sale.total") !== total) {
          throw new Error("El total de la venta no coincide con sus productos.");
        }
        const payments = preparePayments(payload.payments, payload.id, subtotal, discount, surcharge, total);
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
        repositories.sales.replacePayments(payload.id, payments);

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
