import { runInTransaction } from "../database/valueConverters.mjs";

export function createProductService(database, repositories, backupService = null) {
  return {
    saveProduct(product) {
      if (!product || typeof product !== "object" || Array.isArray(product)) throw new Error("El producto no es válido.");
      if (backupService?.isMaintenance?.()) throw new Error("La aplicación está restaurando una copia.");
      let saved;
      try {
        saved = runInTransaction(database, () => repositories.products.save(product));
      } catch (error) {
        const message = String(error?.message ?? error);
        if (message.includes("products.internal_code")) throw new Error("Ya existe un producto con ese código interno.");
        if (message.includes("products.barcode")) throw new Error("Ya existe un producto con ese código de barras.");
        if (message.includes("product.internalCode is required")) throw new Error("Ingresá el código interno del producto.");
        if (message.includes("product.name is required")) throw new Error("Ingresá el nombre del producto.");
        throw error;
      }
      backupService?.queueAutomaticBackup?.();
      return saved;
    },
    deactivateProduct(productId) {
      if (backupService?.isMaintenance?.()) throw new Error("La aplicación está restaurando una copia.");
      const result = runInTransaction(database, () => repositories.products.deactivate(productId));
      backupService?.queueAutomaticBackup?.();
      return result;
    },
  };
}
