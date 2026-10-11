import { microsToCost, milliToQuantity, quantityToMilli, runInTransaction } from "../database/valueConverters.mjs";

const outgoingAdjustmentTypes = new Set(["correction_out", "waste", "own_use", "breakage", "shortage", "supplier_return"]);

export function createStockService(database, repositories) {
  return {
    registerAdjustment({ productId, quantity, reason, ownerName, type = "Ajuste manual", id }) {
      return runInTransaction(database, () => {
        const quantityMilli = quantityToMilli(quantity, "adjustment.quantity");
        const signedQuantityMilli = outgoingAdjustmentTypes.has(type) ? -quantityMilli : quantityMilli;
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
