import {
  effectiveUnitCostMicros, purchaseSubtotalCents, salePriceCentsFromCostAndGain, sumSafeIntegers,
} from "../../electron/database/valueConverters.mjs";
import { roundUpToHundredPesos, scaledText, unusualChange } from "./catalogModel.js";
import { parseCostMicros, parseGainBasisPoints, parseMoneyCents, parseQuantityMilli } from "./numberInput.js";

// Same arithmetic as pos_private.confirm_real_receipt: the discount is part of the effective
// unit cost, and the sale price is the effective cost plus the gain on cost (AGENTS.md §6),
// rounded up to the next hundred pesos like Productos.

export const receiptDocumentTypes = { invoice: "Factura", delivery_note: "Remito" };

export function receiptLineDraft(product) {
  return {
    product, quantity: "", discount: "",
    cost: scaledText(product.last_purchase_cost_micros, 1000000),
    gain: scaledText(product.gain_basis_points, 100),
  };
}

// The receipt being typed survives a reload. Null when there is nothing worth keeping.
export function receiptDraftText(draft) {
  const typed = draft.lines.length || [draft.supplier, draft.documentNumber, draft.total].some((value) => value.trim());
  return typed ? JSON.stringify(draft) : null;
}

const draftTexts = ["supplier", "date", "documentNumber", "total"];
const lineTexts = ["quantity", "cost", "discount", "gain"];
const allTexts = (value, keys) => keys.every((key) => typeof value?.[key] === "string");

export function parseReceiptDraft(text) {
  try {
    const draft = JSON.parse(text);
    const valid = allTexts(draft, draftTexts) && Object.hasOwn(receiptDocumentTypes, draft.documentType)
      && Array.isArray(draft.createdIds) && Array.isArray(draft.lines)
      && draft.lines.every((line) => allTexts(line, lineTexts) && allTexts(line.product, ["id", "name", "unit_type"]));
    return valid ? draft : null;
  } catch {
    return null;
  }
}

// Same key as pos_private.receipt_supplier_key: "Rim S.A." and "RIM SA" are one supplier.
const accents = { Á: "A", É: "E", Í: "I", Ó: "O", Ú: "U", Ü: "U", Ñ: "N", À: "A", È: "E", Ì: "I", Ò: "O", Ù: "U", Â: "A", Ê: "E", Î: "I", Ô: "O", Û: "U" };
const companySuffix = /( (SA|SRL|SAS|SAIC|SACI|SAICYF|SAIYC|SCS|SCA|SH|SOCIEDAD ANONIMA|SOCIEDAD DE RESPONSABILIDAD LIMITADA))+ *$/;

export function supplierKey(name) {
  return name.replace(/\./g, "").toUpperCase().replace(/[ÁÉÍÓÚÜÑÀÈÌÒÙÂÊÎÔÛ]/g, (letter) => accents[letter])
    .replace(/[^A-Z0-9]+/g, " ").replace(companySuffix, "").replace(/ +/g, " ").trim();
}

// A supplier typed in Recepción that no receipt or product sheet uses yet: it is created
// when the receipt is registered.
export function isNewSupplier(name, knownSuppliers) {
  const key = supplierKey(name);
  return key !== "" && !knownSuppliers.some((known) => supplierKey(known) === key);
}

// Products created from this receipt start inactive (they had no price yet). Once the receipt
// gives them a sale price they are activated for Caja.
export function productsToActivate(items, createdIds) {
  return items.filter((item) => createdIds.includes(item.product_id) && item.price_after_cents > 0)
    .map((item) => item.product_id);
}

export function calculateReceiptLine({ product, quantity, cost, discount, gain }) {
  const unit = product.unit_type === "kg" ? "kilo" : "unidad";
  const quantityMilli = parseQuantityMilli(quantity, `la cantidad de ${product.name}`);
  if (!quantityMilli || (product.unit_type === "unit" && quantityMilli % 1000)) {
    throw new Error(`Revisá la cantidad de ${product.name}.`);
  }
  const costMicros = parseCostMicros(cost, `el costo por ${unit} de ${product.name}`);
  if (costMicros == null) throw new Error(`Ingresá el costo por ${unit} de ${product.name} según la factura.`);
  const discountCents = parseMoneyCents(discount, `el descuento de ${product.name}`) ?? 0;
  const gross = purchaseSubtotalCents(quantityMilli, costMicros);
  if (discountCents > gross) throw new Error(`El descuento de ${product.name} supera su importe.`);
  const gainBasisPoints = parseGainBasisPoints(gain, `la ganancia de ${product.name}`) ?? product.gain_basis_points;
  if (gainBasisPoints == null) throw new Error(`Ingresá la ganancia sobre costo de ${product.name}.`);
  const subtotalCents = gross - discountCents;
  const effectiveMicros = effectiveUnitCostMicros(quantityMilli, subtotalCents);
  return {
    request: {
      product_id: product.id, quantity_milli: quantityMilli, invoice_cost_micros: costMicros,
      discount_cents: discountCents, gain_basis_points: gainBasisPoints,
      // Without a configured stock, what arrives becomes the initial one; a recount in Stock corrects it.
      ...(product.stock_milli == null && { initialize_stock: true }),
    },
    subtotalCents,
    priceCents: roundUpToHundredPesos(salePriceCentsFromCostAndGain(effectiveMicros, gainBasisPoints)),
  };
}

// What Caja will charge against what it charges today; without a price yet, the cost against the last one.
export function receiptLineAlert(line) {
  try {
    const { priceCents, request } = calculateReceiptLine(line);
    return line.product.price_cents > 0 ? unusualChange(line.product.price_cents, priceCents)
      : unusualChange(line.product.last_purchase_cost_micros, request.invoice_cost_micros);
  } catch {
    return null;
  }
}

export function buildReceiptRequest({
  id, supplier, date, documentType, documentNumber, total, otherSupplierConfirmed, lines,
}) {
  if (!Object.hasOwn(receiptDocumentTypes, documentType)) throw new Error("Elegí si el comprobante es factura o remito.");
  const reference = documentNumber.trim();
  if (!/^\d{4,5}-\d{8}$/.test(reference)) throw new Error("Ingresá el número de comprobante con formato 0005-00002528.");
  if (!lines.length || lines.length > 150) throw new Error("Agregá entre 1 y 150 productos.");
  const calculated = lines.map(calculateReceiptLine);
  const itemsTotal = sumSafeIntegers(calculated.map((line) => line.subtotalCents), "Total de la recepción");
  const declared = parseMoneyCents(total, "el total del comprobante");
  if (declared != null && declared !== itemsTotal) {
    throw new Error("El total del comprobante no coincide con la suma de los productos.");
  }
  return {
    calculated,
    itemsTotal,
    request: {
      p_request_id: id,
      p_form: {
        supplier: supplier.trim(), received_on: date, document_type: documentType, documents: [reference],
        declared_total_cents: declared,
        initialize_stock: false, other_supplier_confirmed: otherSupplierConfirmed,
        items: calculated.map((line) => line.request),
      },
    },
  };
}
