import { runInTransaction } from "../database/valueConverters.mjs";

export function createSupplierService(database, repositories, backupService = null) {
  return {
    saveSupplier(supplier) {
      if (!supplier || typeof supplier !== "object" || Array.isArray(supplier)) throw new Error("El proveedor no es válido.");
      if (backupService?.isMaintenance?.()) throw new Error("La aplicación está restaurando una copia.");
      let saved;
      try {
        saved = runInTransaction(database, () => repositories.suppliers.save(supplier));
      } catch (error) {
        if (String(error?.message ?? error).includes("suppliers.cuit")) throw new Error("Ya existe un proveedor con ese CUIT.");
        throw error;
      }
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
