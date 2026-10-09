import { runInTransaction } from "../database/valueConverters.mjs";

export function createProductService(database, repositories, backupService = null) {
  return {
    saveProduct(product) {
      if (!product || typeof product !== "object") throw new Error("Invalid product payload.");
      if (backupService?.isMaintenance?.()) throw new Error("La aplicación está restaurando una copia.");
      const saved = runInTransaction(database, () => repositories.products.save(product));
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
