import { createBackupService } from "./backupService.mjs";
import { createMasterDataMigrationService } from "./masterDataMigrationService.mjs";
import { createProductService } from "./productService.mjs";
import { createPurchaseService } from "./purchaseService.mjs";
import { createSaleService } from "./saleService.mjs";
import { createStockService } from "./stockService.mjs";
import { createSupplierService } from "./supplierService.mjs";
import { createSystemService } from "./systemService.mjs";
import { createTestDataCleanupService } from "./testDataCleanupService.mjs";

export function createServices(database, repositories, options = {}) {
  const backupService = createBackupService({ userDataPath: options.userDataPath, database });
  const migrationService = createMasterDataMigrationService({ database, repositories, userDataPath: options.userDataPath, backupService });
  return {
    backups: backupService,
    migration: migrationService,
    products: createProductService(database, repositories, backupService),
    purchases: createPurchaseService(database, repositories, backupService),
    sales: createSaleService(database, repositories, backupService),
    stock: createStockService(database, repositories),
    system: createSystemService({ database, repositories, migrationService, backupService, supportMode: options.supportMode === true }),
    suppliers: createSupplierService(database, repositories, backupService),
    testDataCleanup: createTestDataCleanupService({ database, backupService }),
  };
}
