import { runInTransaction } from "../database/valueConverters.mjs";

export function createSupplierService(database, repositories, backupService = null) {
  return {
    saveSupplier(supplier) {
      if (!supplier || typeof supplier !== "object" || Array.isArray(supplier)) throw new Error("Invalid supplier payload.");
      if (backupService?.isMaintenance?.()) throw new Error("La aplicación está restaurando una copia.");
      const saved = runInTransaction(database, () => repositories.suppliers.save(supplier));
      backupService?.queueAutomaticBackup?.();
      return saved;
    },
    activateSupplier(id) {
      if (backupService?.isMaintenance?.()) throw new Error("La aplicación está restaurando una copia.");
      const result = runInTransaction(database, () => repositories.suppliers.setActive(id, true));
      backupService?.queueAutomaticBackup?.();
      return result;
    },
    deactivateSupplier(id) {
      if (backupService?.isMaintenance?.()) throw new Error("La aplicación está restaurando una copia.");
      const result = runInTransaction(database, () => repositories.suppliers.setActive(id, false));
      backupService?.queueAutomaticBackup?.();
      return result;
    },
    removeSupplier(id) {
      return runInTransaction(database, () => repositories.suppliers.remove(id));
    },
  };
}
