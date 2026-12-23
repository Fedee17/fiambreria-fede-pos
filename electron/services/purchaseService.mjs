import { randomUUID } from "node:crypto";
import { normalizePurchaseDocument } from "../../src/data/purchaseDocuments.js";
import {
  centsToMoney,
  costToMicros,
  effectiveUnitCostMicros,
  gainPercentToBasisPoints,
  microsToCost,
  milliToQuantity,
  moneyToCents,
  nowIso,
  purchaseSubtotalCents,
  quantityToMilli,
  runInTransaction,
  salePriceCentsFromCostAndGain,
  sumSafeIntegers,
  weightedAverageMicros,
} from "../database/valueConverters.mjs";

const DUPLICATE_MESSAGE = "Ya existe una compra de este proveedor con ese comprobante.";

function isValidDocumentDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function requireActiveSupplier(repositories, supplierId) {
  if (!String(supplierId ?? "").trim()) throw new Error("Elegí un proveedor existente.");
  const supplier = repositories.suppliers.get(supplierId);
  if (!supplier) throw new Error("Elegí un proveedor existente.");
  if (supplier.active === false) throw new Error("El proveedor seleccionado está inactivo.");
  return supplier;
}

function validateItem(repositories, item, index, purchaseId) {
  if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("El ítem de la compra no es válido.");
  const product = repositories.products.getRow(item.productId);
  if (!product) throw new Error("El producto seleccionado no existe.");
  if (product.active !== 1) throw new Error("El producto seleccionado está inactivo.");
  let quantityMilli = null;
  try {
    quantityMilli = quantityToMilli(item.quantity ?? item.qty, "purchaseItem.quantity");
  } catch (error) {
    if (String(error?.message ?? "").includes("cannot be negative")) throw new Error("La cantidad debe ser mayor que cero.");
    throw new Error("Ingresá una cantidad válida.");
  }
  if (!quantityMilli || quantityMilli <= 0) throw new Error("La cantidad debe ser mayor que cero.");
  if (product.unit_type === "unit" && quantityMilli % 1000 !== 0) throw new Error("Los productos por unidad aceptan cantidades enteras.");
  if (Number(item.cost ?? item.unitCost) < 0) throw new Error("El costo no puede ser negativo.");
  let unitCostMicros = null;
  try {
    unitCostMicros = costToMicros(item.cost ?? item.unitCost, "purchaseItem.cost");
  } catch (error) {
    if (String(error?.message ?? "").includes("cannot be negative")) throw new Error("El costo no puede ser negativo.");
    throw new Error("Ingresá un costo válido.");
  }
  if (unitCostMicros === null) throw new Error("Ingresá un costo válido.");
  if (unitCostMicros < 0) throw new Error("El costo no puede ser negativo.");
  let discountCents = 0;
  try {
    discountCents = moneyToCents(item.discount ?? 0, "purchaseItem.discount") ?? 0;
  } catch (error) {
    if (String(error?.message ?? "").includes("cannot be negative")) throw new Error("El descuento no puede ser negativo.");
    throw new Error("Ingresá un descuento válido.");
  }
  if (discountCents < 0) throw new Error("El descuento no puede ser negativo.");
  let grossCents;
  try {
    grossCents = purchaseSubtotalCents(quantityMilli, unitCostMicros, 0);
  } catch {
    throw new Error("El subtotal del ítem está fuera del rango permitido.");
  }
  if (discountCents > grossCents) throw new Error("El descuento no puede superar el subtotal del ítem.");
  const subtotalCents = grossCents - discountCents;
  const controlsStock = product.controls_stock === 1;
  const priceManaged = product.unit_type !== "variable";
  const stockBeforeMilli = controlsStock ? (product.stock_quantity_milli ?? 0) : null;
  const stockAfterMilli = controlsStock ? stockBeforeMilli + quantityMilli : null;
  const averageCostBeforeMicros = controlsStock ? (product.average_cost_micros ?? 0) : product.average_cost_micros;
  const costForAverageMicros = effectiveUnitCostMicros(quantityMilli, subtotalCents);
  const averageCostAfterMicros = controlsStock
    ? weightedAverageMicros(stockBeforeMilli, averageCostBeforeMicros, quantityMilli, costForAverageMicros)
    : product.average_cost_micros;
  let gainPercentBasisPoints = null;
  if (priceManaged) {
    try {
      gainPercentBasisPoints = gainPercentToBasisPoints(item.gainPercent ?? item.gain_percent ?? (product.gain_percent_basis_points == null ? null : product.gain_percent_basis_points / 100), "purchaseItem.gainPercent");
    } catch (error) {
      if (String(error?.message ?? "").includes("cannot be negative")) throw new Error("La ganancia sobre costo no puede ser negativa.");
      throw new Error("Ingresá una ganancia sobre costo válida.");
    }
  }
  if (priceManaged && gainPercentBasisPoints === null) throw new Error("Completá Ganancia sobre costo (%) para cada producto.");
  const salePriceBeforeCents = priceManaged ? product.sale_price_cents : null;
  const salePriceAfterCents = priceManaged ? salePriceCentsFromCostAndGain(costForAverageMicros, gainPercentBasisPoints) : null;
  const id = String(item.id ?? `${purchaseId}-item-${index + 1}`).trim();
  if (!id) throw new Error("Falta el identificador de un ítem de la compra.");
  return {
    id,
    product,
    productId: product.id,
    internalCode: product.internal_code,
    productName: product.name,
    unitType: product.unit_type,
    quantityMilli,
    quantity: milliToQuantity(quantityMilli),
    unitCostMicros,
    cost: microsToCost(unitCostMicros),
    discountCents,
    discount: centsToMoney(discountCents),
    note: item.note,
    subtotalCents,
    effectiveTotalCents: subtotalCents,
    effectiveUnitCostMicros: costForAverageMicros,
    gainPercentBasisPoints,
    salePriceBeforeCents,
    salePriceAfterCents,
    salePriceAutoUpdated: priceManaged,
    stockBeforeMilli,
    stockAfterMilli,
    averageCostBeforeMicros,
    averageCostAfterMicros,
    stockMovementId: controlsStock ? `${purchaseId}-stock-${id}` : null,
    controlsStock,
    priceManaged,
  };
}

export function createPurchaseService(database, repositories, backupService) {
  function preparePurchase(purchase) {
    if (!purchase || typeof purchase !== "object") throw new Error("La compra no es válida.");
    const id = String(purchase.id ?? `purchase-${randomUUID()}`).trim();
    if (!id) throw new Error("Falta el identificador de la compra.");
    const idempotencyKey = String(purchase.idempotencyKey ?? purchase.idempotency_key ?? "").trim();
    if (!idempotencyKey) throw new Error("Falta la clave de idempotencia de la compra.");
    const supplier = requireActiveSupplier(repositories, purchase.supplierId);
    const document = normalizePurchaseDocument(purchase);
    const documentDate = String(purchase.documentDate ?? purchase.date ?? "").trim();
    if (!documentDate) throw new Error("Ingresá la fecha del comprobante.");
    if (!isValidDocumentDate(documentDate)) throw new Error("Ingresá una fecha de comprobante válida con formato AAAA-MM-DD.");
    const items = Array.isArray(purchase.items) ? purchase.items : [];
    if (!items.length) throw new Error("Agregá al menos un producto.");
    if (items.length > 500) throw new Error("La compra supera el máximo de 500 ítems.");
    if (items.some((item) => !item || typeof item !== "object" || Array.isArray(item))) throw new Error("El ítem de la compra no es válido.");
    const productIds = items.map((item) => String(item?.productId ?? "").trim());
    if (new Set(productIds).size !== productIds.length) throw new Error("Unificá las líneas repetidas del mismo producto antes de confirmar.");
    const preparedItems = items.map((item, index) => validateItem(repositories, item, index, id));
    const itemIds = preparedItems.map((item) => item.id);
    if (new Set(itemIds).size !== itemIds.length) throw new Error("Hay ítems repetidos en la compra. Volvé a agregarlos antes de confirmar.");
    const totalCents = sumSafeIntegers(preparedItems.map((item) => item.subtotalCents), "El total de la compra");
    if (totalCents < 0) throw new Error("El total no puede ser negativo.");
    if (purchase.total != null && purchase.total !== "") {
      let suppliedTotalCents;
      try {
        suppliedTotalCents = moneyToCents(purchase.total, "purchase.total");
      } catch {
        throw new Error("El total calculado de la compra no es válido.");
      }
      if (suppliedTotalCents !== totalCents) throw new Error("El total calculado de la compra no coincide con sus ítems.");
    }
    if (purchase.declaredTotal != null && String(purchase.declaredTotal).trim() !== "") {
      if (String(purchase.declaredTotal).trim().startsWith("-")) throw new Error("El total declarado no puede ser negativo.");
      let declaredTotalCents;
      try {
        declaredTotalCents = moneyToCents(purchase.declaredTotal, "purchase.declaredTotal");
      } catch {
        throw new Error("Ingresá un total declarado válido.");
      }
      if (declaredTotalCents !== totalCents) throw new Error("El total de los ítems no coincide con el total declarado del comprobante.");
    }
    const owner = purchase.ownerName || purchase.owner ? repositories.owners.ensureByName(purchase.ownerName ?? purchase.owner) : null;
    return {
      id,
      idempotencyKey,
      supplier,
      owner,
      document,
      documentDate,
      items: preparedItems,
      totalCents,
      confirmedAt: purchase.confirmedAt ?? nowIso(),
      note: purchase.note,
      otherDescription: purchase.otherDescription,
    };
  }

  function checkDuplicate(purchase) {
    const supplier = requireActiveSupplier(repositories, purchase.supplierId);
    const document = normalizePurchaseDocument(purchase);
    const duplicate = repositories.purchases.findDuplicate({
      supplierId: supplier.id,
      documentTypeCode: document.documentTypeCode,
      pointOfSaleNormalized: document.pointOfSaleNormalized,
      documentNumberNormalized: document.documentNumberNormalized,
      externalReference: document.externalReference,
    });
    return { duplicate: Boolean(duplicate), purchase: duplicate };
  }

  function confirmPurchase(purchase, options = {}) {
    const existing = repositories.purchases.getByIdempotencyKey(purchase?.idempotencyKey);
    if (existing) return { duplicate: true, purchase: repositories.purchases.getComplete(existing.id) };
    const prepared = preparePurchase(purchase);
    const existingId = repositories.purchases.get(prepared.id);
    if (existingId?.status === "confirmed") throw new Error("La compra ya fue confirmada.");
    const duplicate = repositories.purchases.findDuplicate({
      supplierId: prepared.supplier.id,
      documentTypeCode: prepared.document.documentTypeCode,
      pointOfSaleNormalized: prepared.document.pointOfSaleNormalized,
      documentNumberNormalized: prepared.document.documentNumberNormalized,
      externalReference: prepared.document.externalReference,
    });
    if (duplicate) throw new Error(DUPLICATE_MESSAGE);

    let result;
    try {
      result = runInTransaction(database, () => {
      const duplicateInsideTransaction = repositories.purchases.findDuplicate({
        supplierId: prepared.supplier.id,
        documentTypeCode: prepared.document.documentTypeCode,
        pointOfSaleNormalized: prepared.document.pointOfSaleNormalized,
        documentNumberNormalized: prepared.document.documentNumberNormalized,
        externalReference: prepared.document.externalReference,
      });
      if (duplicateInsideTransaction) throw new Error(DUPLICATE_MESSAGE);
      repositories.purchases.insertConfirmedPurchase({
        id: prepared.id,
        idempotencyKey: prepared.idempotencyKey,
        supplierId: prepared.supplier.id,
        supplierNameSnapshot: prepared.supplier.name,
        documentDate: prepared.documentDate,
        documentTypeCode: prepared.document.documentTypeCode,
        documentTypeLabel: prepared.document.documentTypeLabel,
        pointOfSaleNormalized: prepared.document.pointOfSaleNormalized,
        documentNumberNormalized: prepared.document.documentNumberNormalized,
        externalReference: prepared.document.externalReference,
        otherDescription: prepared.otherDescription,
        ownerId: prepared.owner?.id,
        owner: prepared.owner?.name,
        totalCents: prepared.totalCents,
        confirmedAt: prepared.confirmedAt,
        note: prepared.note,
      });

      for (const item of prepared.items) {
        repositories.purchases.insertItem({ ...item, purchaseId: prepared.id });
        if (item.priceManaged) {
          repositories.products.applyPurchasePricing(item.product.id, {
            stockMilli: item.controlsStock ? item.stockAfterMilli : item.product.stock_quantity_milli,
            averageCostMicros: item.averageCostAfterMicros,
            lastPurchaseCostMicros: item.effectiveUnitCostMicros,
            gainPercentBasisPoints: item.gainPercentBasisPoints,
            salePriceCents: item.salePriceAfterCents,
            priceAutoUpdatedAt: prepared.confirmedAt,
          });
        }
        if (!item.controlsStock) continue;
        const movement = repositories.stockMovements.insert({
          id: item.stockMovementId,
          productId: item.product.id,
          productCode: item.product.internal_code,
          productName: item.product.name,
          type: "Compra",
          quantity: item.quantity,
          stockBefore: milliToQuantity(item.stockBeforeMilli),
          stockAfter: milliToQuantity(item.stockAfterMilli),
          reason: `Compra ${prepared.supplier.name}`,
          origin: "purchase",
          sourceDocumentId: prepared.id,
          ownerId: prepared.owner?.id,
          owner: prepared.owner?.name,
          supplierId: prepared.supplier.id,
          supplierNameSnapshot: prepared.supplier.name,
          documentSnapshot: prepared.document.documentSnapshot,
          averageCost: microsToCost(item.averageCostAfterMicros),
          unitCost: item.cost,
        });
        repositories.purchases.linkItemMovement(item.id, movement.id);
        if (options.simulateFailureAfterStock || options.simulateFailureAfterMovement) throw new Error("Simulated purchase failure.");
      }
      return repositories.purchases.getComplete(prepared.id);
      });
    } catch (error) {
      const maybeExisting = repositories.purchases.getByIdempotencyKey(prepared.idempotencyKey);
      if (maybeExisting) return { duplicate: true, purchase: repositories.purchases.getComplete(maybeExisting.id) };
      if (String(error?.message ?? error).includes("UNIQUE")) throw new Error(DUPLICATE_MESSAGE);
      throw error;
    }

    backupService?.queueAutomaticBackup?.();
    return { duplicate: false, purchase: result };
  }

  return {
    checkDuplicate,
    confirmPurchase,
  };
}
