import { microsToCost, milliToQuantity, quantityToMilli, runInTransaction } from "../database/valueConverters.mjs";

import { DEFAULT_STOCK_ADJUSTMENT_TYPE, stockAdjustmentDirection } from "./stockAdjustmentTypes.mjs";

export const INVALID_ADJUSTMENT_QUANTITY_MESSAGE = "La cantidad debe ser positiva: entera para productos por unidad o con hasta tres decimales para productos por peso.";

function invalidQuantity() {
  return Object.assign(new Error(INVALID_ADJUSTMENT_QUANTITY_MESSAGE), { code: "INVALID_ADJUSTMENT_QUANTITY" });
}

export function createStockService(database, repositories) {
  return {
    registerAdjustment({ productId, quantity, reason, ownerName, type = DEFAULT_STOCK_ADJUSTMENT_TYPE, id }) {
      const direction = stockAdjustmentDirection(type);
      return runInTransaction(database, () => {
        let quantityMilli;
        try {
          if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0) throw invalidQuantity();
          quantityMilli = quantityToMilli(quantity, "adjustment.quantity");
          if (quantityMilli <= 0) throw invalidQuantity();
        } catch {
          throw invalidQuantity();
        }
        const signedQuantityMilli = direction === "out" ? -quantityMilli : quantityMilli;
        const existing = id ? repositories.stockMovements.get(id) : null;
        if (existing) {
          if (existing.origin !== "adjustment" || existing.productId !== productId ||
              quantityToMilli(existing.quantity, "movement.quantity", { allowNegative: true }) !== signedQuantityMilli || existing.type !== type ||
              (existing.reason ?? "") !== String(reason ?? "").trim() ||
              (existing.owner ?? "") !== String(ownerName ?? "").trim()) {
            throw Object.assign(new Error("Este identificador ya se usó para otro movimiento."), { code: "VALIDATION_ERROR" });
          }
          return existing;
        }
        const product = repositories.products.getRow(productId);
        if (!product) throw Object.assign(new Error("Product not found."), { code: "PRODUCT_NOT_FOUND" });
        if (product.controls_stock !== 1) {
          throw Object.assign(new Error("Este producto no controla stock. No se puede registrar el ajuste."), { code: "STOCK_NOT_CONTROLLED" });
        }
        // Apply new quantity rules only after historical idempotent replay.
        // Compare with the exact stored scale instead of rounding excess decimals.
        if (quantity !== milliToQuantity(quantityMilli) ||
            (product.unit_type === "unit" && !Number.isInteger(quantity))) {
          throw invalidQuantity();
        }
        const owner = ownerName ? repositories.owners.ensureByName(ownerName) : null;
        const stockBefore = product.stock_quantity_milli ?? 0;
        const stockAfter = stockBefore + signedQuantityMilli;
        repositories.products.setStockAndCost(product.id, stockAfter, product.average_cost_micros);
        return repositories.stockMovements.insert({
          id,
          productId: product.id,
          productCode: product.internal_code,
          productName: product.name,
          type,
          quantity: milliToQuantity(signedQuantityMilli),
          stockBefore: milliToQuantity(stockBefore),
          stockAfter: milliToQuantity(stockAfter),
          reason,
          origin: "adjustment",
          ownerId: owner?.id,
          owner: owner?.name,
          averageCost: microsToCost(product.average_cost_micros),
        });
      });
    },
  };
}
