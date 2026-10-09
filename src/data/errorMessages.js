export const GENERIC_OPERATION_ERROR = "No pudimos completar la operación. Intentá nuevamente.";
export const DUPLICATE_PURCHASE_MESSAGE = "Ya existe una compra de este proveedor con ese comprobante.";

const BUSINESS_MESSAGES = [
  DUPLICATE_PURCHASE_MESSAGE,
  "Elegí un proveedor existente.",
  "El proveedor seleccionado está inactivo.",
  "El producto seleccionado no existe.",
  "El producto seleccionado está inactivo.",
  "La cantidad debe ser mayor que cero.",
  "Los productos por unidad aceptan cantidades enteras.",
  "El costo no puede ser negativo.",
  "El descuento no puede ser negativo.",
  "El descuento no puede superar el subtotal del ítem.",
  "Completá Ganancia sobre costo (%) para cada producto.",
  "Ingresá la fecha del comprobante.",
  "Agregá al menos un producto.",
  "El total no puede ser negativo.",
];

const TECHNICAL_PATTERNS = [
  /Error invoking remote method/i,
  /\bSQLITE_/i,
  /\bUNIQUE\b/i,
  /\bFOREIGN KEY\b/i,
  /\bbusiness\.sqlite\b/i,
  /\belectron[\\/]/i,
  /\bat\s+\S+/i,
];

export function userFacingErrorMessage(error, fallback = GENERIC_OPERATION_ERROR) {
  const message = String(error?.message ?? error ?? "").trim();
  if (!message) return fallback;
  const business = BUSINESS_MESSAGES.find((item) => message.includes(item));
  if (business) return business;
  if (TECHNICAL_PATTERNS.some((pattern) => pattern.test(message))) return fallback;
  return message;
}
