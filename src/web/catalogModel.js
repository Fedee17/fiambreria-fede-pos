import {
  salePriceCentsFromCostAndGain,
} from "../../electron/database/valueConverters.mjs";
import { parseCostMicros, parseGainBasisPoints, parseMoneyCents, parseQuantityMilli } from "./numberInput.js";

export const productFields = [
  ["name", "Nombre", { required: true, maxLength: 150 }],
  ["code", "Código interno", { required: true, maxLength: 80 }],
  ["barcode", "Código de barras", { maxLength: 80 }],
  ["category", "Rubro"],
  ["price_cents", "Precio de venta", { inputMode: "decimal" }],
  ["average_cost_micros", "Costo promedio", { inputMode: "decimal" }],
  ["gain_basis_points", "Ganancia sobre costo (%)", { inputMode: "decimal" }],
  ["stock_min_milli", "Stock mínimo", { inputMode: "decimal" }],
];

export const supplierFields = [
  ["name", "Nombre comercial", { required: true, maxLength: 150 }],
  ["legal_name", "Razón social", { maxLength: 150 }],
  ["cuit", "CUIT", { inputMode: "numeric", maxLength: 15 }],
  ["phone", "Teléfono", { type: "tel", maxLength: 80 }],
  ["email", "Correo electrónico", { type: "email", maxLength: 150 }],
  ["contact_name", "Contacto", { maxLength: 150 }],
  ["address", "Dirección", { maxLength: 250 }],
  ["notes", "Observaciones", { maxLength: 500 }],
];

const productScales = { price_cents: 100, average_cost_micros: 1000000, gain_basis_points: 100, stock_min_milli: 1000 };
export const unclassifiedCategory = "Sin clasificar";
const starterCategories = ["Almacén", "Bebidas", "Fiambres", "Lácteos", "Limpieza", "Panificados", "Quesos"];

export function productCategoryOptions(products) {
  const categories = new Set(starterCategories);
  for (const { category } of products) {
    if (category && category !== unclassifiedCategory) categories.add(category);
  }
  return [unclassifiedCategory, ...[...categories].sort((a, b) => a.localeCompare(b, "es-AR"))];
}
const scaledConverters = {
  price_cents: parseMoneyCents,
  average_cost_micros: parseCostMicros,
  gain_basis_points: parseGainBasisPoints,
  stock_min_milli: parseQuantityMilli,
};

export function scaledText(value, scale, minimumDecimals = 0) {
  if (value == null) return "";
  const units = BigInt(value);
  const divisor = BigInt(scale);
  const fraction = String(units % divisor).padStart(String(scale).length - 1, "0").replace(/0+$/, "").padEnd(minimumDecimals, "0");
  return fraction ? `${units / divisor},${fraction}` : String(units / divisor);
}

export function catalogDraft(entity, record = {}) {
  const fields = entity === "products" ? productFields : supplierFields;
  const values = Object.fromEntries(fields.map(([key]) => [key,
    entity === "products" && productScales[key] ? scaledText(record[key], productScales[key]) : record[key] ?? "",
  ]));
  return entity === "products"
    ? { ...values, category: values.category || unclassifiedCategory, unit_type: record.unit_type ?? "unit",
      scale_plu: record.scale_plu ?? "", controls_stock: record.id == null || record.stock_milli != null, active: record.active ?? true }
    : { ...values, active: record.active ?? true };
}

export function catalogPayload(entity, draft) {
  if (entity === "suppliers") {
    if (!/^TEST-.+/.test(draft.name.trim())) throw new Error("El nombre comercial debe empezar con TEST-.");
    if (draft.cuit.trim() && draft.cuit.replace(/\D/g, "") !== "20111111112") throw new Error("Usá el CUIT sintético de prueba.");
    if (draft.email.trim() && !/\.test$/i.test(draft.email.trim())) throw new Error("Usá un correo sintético que termine en .test.");
    return draft;
  }
  const code = draft.code.trim();
  if (!code || code.length > 80) throw new Error("Ingresá un código interno de 1 a 80 caracteres.");
  const plu = draft.unit_type === "kg" ? (draft.scale_plu ?? "").trim() : "";
  if (plu && (!/^\d{1,5}$/.test(plu) || /^0+$/.test(plu))) {
    throw new Error("Ingresá un PLU de balanza entre 1 y 99999.");
  }
  const values = { ...draft, code, scale_plu: plu ? plu.padStart(5, "0") : null };
  if (draft.unit_type === "variable") return {
    ...values, controls_stock: false, price_cents: null,
    average_cost_micros: null, gain_basis_points: null, stock_min_milli: null,
  };
  for (const [key, label] of productFields) {
    const convert = scaledConverters[key];
    if (!convert) continue;
    values[key] = convert(draft[key], label.toLowerCase());
  }
  return values;
}

// Real product prices are rounded up to the next hundred pesos (10000 cents), as Productos shows.
export function roundUpToHundredPesos(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("Revisá el precio de venta.");
  const rounded = Number(((BigInt(cents) + 9999n) / 10000n) * 10000n);
  if (!Number.isSafeInteger(rounded)) throw new Error("El precio de venta es demasiado grande.");
  return rounded;
}

// A price or cost three times the previous one (or a third of it) is usually a zero too many
// or too few. Null when the change looks normal or there is nothing to compare with.
export function unusualChange(before, after) {
  if (!(before > 0) || !(after > 0)) return null;
  const up = after >= before * 3;
  if (!up && after * 3 > before) return null;
  return `${Math.round(up ? after / before : before / after)} veces más ${up ? "caro" : "barato"} que antes`;
}

// Price Productos suggests while the operator types the last cost or the gain: the same
// formula as Recepción (last cost × (1 + gain)), rounded up to the hundred pesos.
// Returns null while either value is empty or not yet valid.
export function suggestedRealPrice(costText, gainText) {
  try {
    const cost = parseCostMicros(costText, "el último costo de compra");
    const gain = parseGainBasisPoints(gainText, "la ganancia");
    if (cost == null || gain == null || cost <= 0) return null;
    return roundUpToHundredPesos(salePriceCentsFromCostAndGain(cost, gain));
  } catch {
    return null;
  }
}

// One edit to the Productos sheet. Typing the last cost or the gain recalculates the sale
// price; while either is empty or incomplete, the price goes back to the one the operator
// last typed (or the saved one), never to a figure from a half-typed value.
export function changeProductDraft(draft, field, value, typedPrice) {
  const next = { ...draft, [field]: value };
  if (field === "gain_basis_points" || field === "last_purchase_cost_micros") {
    const suggested = suggestedRealPrice(next.last_purchase_cost_micros, next.gain_basis_points);
    next.price_cents = suggested == null ? typedPrice : scaledText(suggested, 100);
  }
  return next;
}

// A receipt line in the product sheet: "05/12/2026" and "10 u." or "1,5 kg".
export function receiptDateText(isoDate) {
  const [year, month, day] = String(isoDate).split("-");
  return `${day}/${month}/${year}`;
}

export function receiptQuantityText(quantityMilli, unitType) {
  return `${scaledText(quantityMilli, 1000)} ${unitType === "kg" ? "kg" : "u."}`;
}

// Gain in pesos per unit (or per kilo): final price minus the last cost, half-up to cents.
export function gainCents(priceCents, costText) {
  try {
    const cost = parseCostMicros(costText, "el último costo de compra");
    if (priceCents == null || cost == null || cost <= 0) return null;
    return BigInt(priceCents) - (BigInt(cost) + 5000n) / 10000n;
  } catch {
    return null;
  }
}
