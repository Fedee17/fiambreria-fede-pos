import { moneyToCents, quantityToMilli } from "./paymentLogic.js";

export const FISCAL_OPTION_ARCA_LABEL = "Facturar con ARCA";
export const FISCAL_OPTION_N_LABEL = "Registrar venta interna";
export const TEMP_TEST_FINALIZATION_LABEL = "Finalizar venta de prueba";
export const FISCAL_FLOW_ARCA = "ARCA";
export const FISCAL_FLOW_N = "N";
export const FISCAL_STATUS_ARCA_INITIAL = "arca_pending";
export const FISCAL_STATUS_N_INITIAL = "n_pending";

export function createSaleFinalizationId(saleId, selectedOption) {
  return `sale-${saleId}-${selectedOption}-${Date.now()}`;
}

export function buildSaleFinalization({ sale, products, paymentResult, selectedOption, fiscalFlow, fiscalStatus, transactionId, createMovement, roundStock, numberFormat }) {
  if (!sale) throw new Error("No hay venta activa para finalizar.");
  if (!transactionId) throw new Error("Falta identificador de idempotencia.");
  const stockItems = sale.items.filter((item) => item.controlsStock);
  const movements = [];
  const nextProducts = products.map((product) => {
    const sold = stockItems.filter((item) => item.productId === product.id).reduce((sum, item) => sum + item.qty, 0);
    if (!sold) return product;
    const stockBefore = product.stock ?? 0;
    const stockAfter = roundStock(stockBefore - sold);
    movements.push(createMovement(product, "Venta", -sold, `Venta #${String(sale.id).padStart(4, "0")}: -${numberFormat.format(sold)} ${product.unitType === "kg" ? "kg" : "un"}`, {
      saleId: sale.id,
      owner: sale.owner,
      stockBefore,
      stockAfter,
      averageCostBefore: product.averageCost,
      averageCostAfter: product.averageCost,
      reference: sale.customer,
      selectedOption,
      fiscalFlow,
      fiscalStatus,
      transactionId,
    }));
    return { ...product, stock: stockAfter };
  });

  return {
    transactionId,
    products: nextProducts,
    movements,
    receipt: {
      sale,
      ...paymentResult,
      selectedOption,
      fiscalFlow,
      transactionId,
      fiscalStatus,
    },
  };
}

export function buildSaleFinalizationARCA(args) {
  return buildSaleFinalization({
    ...args,
    selectedOption: args.selectedOption,
    fiscalFlow: FISCAL_FLOW_ARCA,
    fiscalStatus: FISCAL_STATUS_ARCA_INITIAL,
  });
}

export function buildSaleFinalizationN(args) {
  return buildSaleFinalization({
    ...args,
    selectedOption: args.selectedOption,
    fiscalFlow: FISCAL_FLOW_N,
    fiscalStatus: FISCAL_STATUS_N_INITIAL,
  });
}

/**
 * Request for the main process (botón 2 on desktop). Amounts travel as integers; the main process
 * recalculates them and rejects the sale if they do not match what the cashier charged.
 */
export function buildInternalSaleInput({ sale, paymentResult, checkoutId, visibleNumber }) {
  if (!sale?.items?.length) throw new Error("No hay venta activa para finalizar.");
  if (!checkoutId) throw new Error("Falta identificador de idempotencia.");
  return {
    checkoutId,
    owner: sale.owner,
    visibleNumber: visibleNumber ?? "",
    reference: sale.customer ?? "",
    items: sale.items.map((item) => ({
      productId: item.productId,
      quantityMilli: quantityToMilli(item.qty),
      unitPriceCents: moneyToCents(item.unitPrice, "precio"),
    })),
    payment: {
      subtotalCents: paymentResult.subtotalCents,
      totalCents: paymentResult.totalCents,
      payments: paymentResult.payments.map((part) => ({
        method: part.method,
        baseAmountCents: part.baseAmountCents,
        receivedAmountCents: part.receivedAmountCents ?? null,
        payableAmountCents: part.payableAmountCents,
      })),
    },
  };
}

export async function runSaleSQLiteTransaction({ transactionId, processedTransactions, fail = false, work }) {
  if (processedTransactions?.has(transactionId)) return { duplicate: true };
  if (fail) throw new Error("No pudimos registrar el cobro. Revisá la conexión e intentá nuevamente.");
  const result = await work();
  processedTransactions?.add(transactionId);
  return { duplicate: false, result };
}
