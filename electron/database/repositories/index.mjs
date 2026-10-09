import { createFiscalRepository } from "./fiscalRepository.mjs";
import { createOwnerRepository } from "./ownerRepository.mjs";
import { createProductRepository } from "./productRepository.mjs";
import { createPurchaseRepository } from "./purchaseRepository.mjs";
import { createSaleRepository } from "./saleRepository.mjs";
import { createStockMovementRepository } from "./stockMovementRepository.mjs";
import { createSupplierRepository } from "./supplierRepository.mjs";

export function createRepositories(database) {
  return {
    fiscal: createFiscalRepository(database),
    owners: createOwnerRepository(database),
    products: createProductRepository(database),
    purchases: createPurchaseRepository(database),
    sales: createSaleRepository(database),
    stockMovements: createStockMovementRepository(database),
    suppliers: createSupplierRepository(database),
  };
}
