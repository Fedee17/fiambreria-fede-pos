export function cashierKeys(url, userId) {
  return {
    sales: `pos-test-open-sales:${url}:${userId}`,
    checkout: `pos-test-checkout:${url}:${userId}`,
    offlineSales: `pos-offline-sales:${url}:${userId}`,
    catalog: `pos-catalog:${url}:${userId}`,
  };
}

export function restoreCashierStorage(keys, previous, durable) {
  // Recover the checkout first so an interrupted migration never unlocks its draft.
  for (const key of [keys.checkout, keys.sales]) {
    const legacy = previous.getItem(key);
    if (legacy === null) continue;
    const saved = durable.getItem(key);
    if (saved === null) durable.setItem(key, legacy);
    else if (key === keys.checkout && saved !== legacy) {
      throw new Error("Hay dos confirmaciones pendientes para esta Caja.");
    }
    previous.removeItem(key);
  }
}
