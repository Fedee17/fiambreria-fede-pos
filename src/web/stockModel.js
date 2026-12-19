import { formatQuantity } from "./checkoutModel.js";

export const stockAmount = (value, unit) => `${formatQuantity(value)} ${unit === "kg" ? "kg" : "u."}`;

export function isLowStock(product) {
  return product?.stock_milli != null && product.stock_min_milli != null
    && product.stock_milli <= product.stock_min_milli;
}

export function productsToRestock(products) {
  return products.filter((product) => product.active && isLowStock(product));
}
