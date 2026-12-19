import { microsToCost, milliToQuantity, quantityToMilli, runInTransaction } from "../database/valueConverters.mjs";

export function createStockService(database, repositories, backupService) {
  return {
    registerAdjustment(adjustment) {
      if (!adjustment || typeof adjustment !== "object" || Array.isArray(adjustment)) throw new Error("El ajuste no es válido.");
      const { productId, quantity, ownerName, type = "Ajuste manual", id } = adjustment;
      const reason = String(adjustment.reason ?? "").trim();
      const cleanType = String(type ?? "").trim();
      if (!String(id ?? "").trim()) throw new Error("Falta el identificador del ajuste.");
      if (!reason) throw new Error("Ingresá el motivo del ajuste.");
      if (reason.length > 300) throw new Error("El motivo del ajuste es demasiado largo.");
      if (!cleanType) throw new Error("Falta el tipo de ajuste.");

      const result = runInTransaction(database, () => {
        const product = repositories.products.getRow(productId);
        if (!product) throw new Error("El producto seleccionado ya no existe.");
        if (product.controls_stock !== 1) throw new Error("Este producto no controla stock.");
        const quantityMilli = quantityToMilli(quantity, "adjustment.quantity", { allowNegative: true });
        if (!quantityMilli) throw new Error("La cantidad del ajuste debe ser distinta de cero.");
        if (product.unit_type === "unit" && quantityMilli % 1000 !== 0) throw new Error("Los productos por unidad aceptan cantidades enteras.");
        const existing = repositories.stockMovements.get(id);
        if (existing) {
          const sameRequest = existing.origin === "adjustment" && existing.productId === productId &&
            quantityToMilli(existing.quantity, "movement.quantity", { allowNegative: true }) === quantityMilli &&
            existing.reason === reason && existing.type === cleanType;
          if (!sameRequest) throw new Error("El identificador del ajuste ya fue utilizado con otros datos.");
          return { duplicate: true, movement: existing, product: repositories.products.get(productId) };
        }
        const owner = ownerName ? repositories.owners.ensureByName(ownerName) : null;
        const stockBefore = product.stock_quantity_milli ?? 0;
        const stockAfter = stockBefore + quantityMilli;
        repositories.products.setStockAndCost(product.id, stockAfter, product.average_cost_micros);
        const movement = repositories.stockMovements.insert({
          id,
          productId: product.id,
          productCode: product.internal_code,
          productName: product.name,
          type: cleanType,
          quantity: milliToQuantity(quantityMilli),
          stockBefore: milliToQuantity(stockBefore),
          stockAfter: milliToQuantity(stockAfter),
          reason,
          origin: "adjustment",
          ownerId: owner?.id,
          owner: owner?.name,
          averageCost: microsToCost(product.average_cost_micros),
        });
        return { duplicate: false, movement, product: repositories.products.get(product.id) };
      });
      if (!result.duplicate) backupService?.queueAutomaticBackup?.();
      return result;
    },
  };
}
