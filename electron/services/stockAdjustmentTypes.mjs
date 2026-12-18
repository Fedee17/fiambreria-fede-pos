// UI adjustment keys plus the existing service default for callers omitting type.
export const DEFAULT_STOCK_ADJUSTMENT_TYPE = "Ajuste manual";
export const stockAdjustmentDirections = Object.freeze({
  initial: "in",
  correction_in: "in",
  correction_out: "out",
  waste: "out",
  own_use: "out",
  breakage: "out",
  shortage: "out",
  customer_return: "in",
  supplier_return: "out",
  [DEFAULT_STOCK_ADJUSTMENT_TYPE]: "in",
});

export const INVALID_ADJUSTMENT_TYPE_MESSAGE = "El tipo de ajuste no es válido. Seleccioná una opción disponible.";

export function stockAdjustmentDirection(type = DEFAULT_STOCK_ADJUSTMENT_TYPE) {
  if (typeof type !== "string" || !Object.hasOwn(stockAdjustmentDirections, type)) {
    throw Object.assign(new Error(INVALID_ADJUSTMENT_TYPE_MESSAGE), { code: "INVALID_ADJUSTMENT_TYPE" });
  }
  return stockAdjustmentDirections[type];
}
