// The last catalog, kept outside localStorage so it never takes the space of the open sales.
const cacheName = "pos-catalog";
const address = (key) => `/${encodeURIComponent(key)}`;

export async function readCatalog(key) {
  try {
    const saved = await (await caches.open(cacheName)).match(address(key));
    const products = await saved?.json();
    return Array.isArray(products) && products.length ? products : null;
  } catch {
    return null;
  }
}

export async function saveCatalog(key, products) {
  try {
    await (await caches.open(cacheName)).put(address(key), Response.json(products));
  } catch {
    // Without a saved copy Caja still works with the catalog in memory.
  }
}
