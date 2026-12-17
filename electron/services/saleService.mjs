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
import { buildCombinedPaymentPlan, buildSinglePaymentPlan } from "../../src/data/paymentLogic.js";

const paymentMethods = new Set(["cash", "transfer", "debit", "credit", "qr"]);
const PAYMENT_CHANGED = "Los importes del pago cambiaron. Volvé a calcularlos.";

function plainObject(value, message) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
  return value;
}

function boundedText(value, max, message) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new Error(message);
  return value.trim();
}

function boundedInteger(value, min, max, message) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(message);
  return value;
}

/**
 * Validates a cart sent by the renderer for "Registrar venta interna" and rebuilds every amount
 * on the main process. The renderer's totals are only accepted if they match the recalculation.
 */
function prepareInternalSale(repositories, input) {
  plainObject(input, "La venta no es válida.");
  const checkoutId = boundedText(input.checkoutId, 100, "Identificador de venta inválido.");
  if (!/^[a-zA-Z0-9_-]+$/.test(checkoutId)) throw new Error("Identificador de venta inválido.");
  const owner = boundedText(input.owner, 80, "Falta el dueño de la venta.");
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 500) throw new Error("La venta debe contener productos.");

  const items = input.items.map((raw) => {
    const item = plainObject(raw, "Producto inválido.");
    const productId = boundedText(item.productId, 100, "Producto inválido.");
    const product = repositories.products.getRow(productId);
    if (!product || product.active !== 1) throw new Error("Hay un producto inexistente o inactivo en la venta.");
    const quantityMilli = boundedInteger(item.quantityMilli, 1, 10_000_000, "Cantidad inválida.");
    if (product.unit_type === "unit" && quantityMilli % 1000) throw new Error("La cantidad de unidades debe ser entera.");
    const unitPriceCents = boundedInteger(item.unitPriceCents, 0, 10_000_000_000, "Precio inválido.");
    return { productId, quantityMilli, unitPriceCents, totalCents: lineSubtotalCents(quantityMilli, unitPriceCents) };
  });
  const subtotalCents = items.reduce((sum, item) => sum + item.totalCents, 0);

  const supplied = plainObject(input.payment, "Pago inválido.");
  const parts = supplied.payments;
  if (!Array.isArray(parts) || ![1, 2].includes(parts.length)) throw new Error("Pago inválido.");
  parts.forEach((part) => plainObject(part, "Pago inválido."));
  const plan = parts.length === 1
    ? buildSinglePaymentPlan({ subtotalCents, method: parts[0].method, cashReceivedCents: parts[0].receivedAmountCents ?? null })
    : buildCombinedPaymentPlan({ subtotalCents, firstMethod: parts[0].method, secondMethod: parts[1].method, firstAmountCents: parts[0].baseAmountCents });
  if (plan.subtotalCents !== supplied.subtotalCents || plan.totalCents !== supplied.totalCents ||
      plan.payments.some((part, index) => part.payableAmountCents !== parts[index].payableAmountCents)) {
    throw new Error(PAYMENT_CHANGED);
  }

  return {
    checkoutId,
    owner,
    visibleNumber: typeof input.visibleNumber === "string" ? input.visibleNumber.trim().slice(0, 50) : "",
    reference: typeof input.reference === "string" ? input.reference.trim().slice(0, 180) : "",
    items,
    plan,
  };
}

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

export function createSaleService(database, repositories, backupService = null) {
  const service = {
    /**
     * "Registrar venta interna" (botón 2): persists sale, items, payments, stock and movements
     * in one SQLite transaction. Retrying with the same checkoutId never duplicates anything.
     */
    finalizeInternalSale(input) {
      const sale = prepareInternalSale(repositories, input);
      const result = service.finalizeCommercialSale({
        id: `sale-${sale.checkoutId}`,
        idempotencyKey: `internal-${sale.checkoutId}`,
        ownerName: sale.owner,
        visibleNumber: sale.visibleNumber,
        reference: sale.reference,
        finalizationPath: "N",
        fiscalStatus: "not_invoiced",
        items: sale.items.map((item) => ({
          productId: item.productId,
          quantity: milliToQuantity(item.quantityMilli),
          unitPrice: centsToMoney(item.unitPriceCents),
        })),
        discount: centsToMoney(sale.plan.discountCents),
        surcharge: centsToMoney(sale.plan.surchargeCents),
        total: centsToMoney(sale.plan.totalCents),
        payments: sale.plan.payments.map((part) => ({
          method: part.method,
          amount: centsToMoney(part.payableAmountCents),
          discount: centsToMoney(Math.max(0, -part.adjustmentCents)),
          surcharge: centsToMoney(Math.max(0, part.adjustmentCents)),
        })),
      });
      if (!result.duplicate) backupService?.queueAutomaticBackup?.();
      return result;
    },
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
  return service;
}
