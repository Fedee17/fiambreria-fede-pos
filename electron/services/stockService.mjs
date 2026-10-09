import { microsToCost, milliToQuantity, quantityToMilli, runInTransaction } from "../database/valueConverters.mjs";

export function createStockService(database, repositories) {
  return {
    registerAdjustment({ productId, quantity, reason, ownerName, type = "Ajuste manual", id }) {
      return runInTransaction(database, () => {
        const product = repositories.products.getRow(productId);
        if (!product) throw new Error("Product not found.");
        const owner = ownerName ? repositories.owners.ensureByName(ownerName) : null;
        const quantityMilli = quantityToMilli(quantity, "adjustment.quantity");
        const stockBefore = product.stock_quantity_milli ?? 0;
        const stockAfter = stockBefore + quantityMilli;
        repositories.products.setStockAndCost(product.id, stockAfter, product.average_cost_micros);
        return repositories.stockMovements.insert({
          id,
          productId: product.id,
          productCode: product.internal_code,
          productName: product.name,
          type,
          quantity: milliToQuantity(quantityMilli),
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
