import { MOVEMENTS_KEY, PURCHASES_KEY, STORAGE_KEY, SUPPLIERS_KEY } from "./inventoryStore.js";

export const FALLBACK_CLEANUP_BACKUP_REASON = "pre-test-data-cleanup";

function readArray(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function cleanFallbackSnapshot(rawStorage) {
  const inventory = readArray(rawStorage[STORAGE_KEY]);
  const cleanedInventory = inventory.map((product) => ({ ...product, stock: 0 }));
  const cleaned = {
    ...rawStorage,
    [STORAGE_KEY]: JSON.stringify(cleanedInventory),
    [SUPPLIERS_KEY]: JSON.stringify([]),
    [PURCHASES_KEY]: JSON.stringify([]),
    [MOVEMENTS_KEY]: JSON.stringify([]),
  };
  return {
    backup: {
      reason: FALLBACK_CLEANUP_BACKUP_REASON,
      createdAt: new Date().toISOString(),
      storage: { ...rawStorage },
    },
    cleaned,
  };
}
