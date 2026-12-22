import { businessDay, todaysPromotion } from "./promotionModel.js";

// The products of the last sales charged on this PC, newest first. Losing them only changes the order of the shelf.
const remembered = 200;

export function recentlySold(key, storage = localStorage) {
  try {
    const ids = JSON.parse(storage.getItem(key));
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

export function rememberSold(key, items, storage = localStorage) {
  try {
    const ids = [...items.map((item) => item.product_id), ...recentlySold(key, storage)].slice(0, remembered);
    storage.setItem(key, JSON.stringify(ids));
  } catch {
    // The sale is already charged: a shelf in another order is not worth an error.
  }
}

// What the counter has to look for by hand goes first: the best sellers without a barcode, today's
// promotions, what is sold by weight, the rest without a barcode and, last, what the reader already finds.
export function shelfProducts(products, sold, at = new Date()) {
  const today = businessDay(at);
  const times = new Map();
  for (const id of sold) times.set(id, (times.get(id) ?? 0) + 1);
  const rank = (product) => [
    product.barcode ? 0 : times.get(product.id) ?? 0, todaysPromotion(product, today) ? 1 : 0, product.unit_type === "kg" ? 1 : 0,
    product.barcode ? 0 : 1, times.get(product.id) ?? 0,
  ];
  return products
    .map((product) => ({ product, rank: rank(product) }))
    .sort((left, right) => {
      const place = left.rank.findIndex((value, index) => value !== right.rank[index]);
      return place < 0 ? left.product.name.localeCompare(right.product.name, "es") : right.rank[place] - left.rank[place];
    })
    .map(({ product }) => product);
}
