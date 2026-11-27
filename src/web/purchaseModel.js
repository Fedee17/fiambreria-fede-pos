import {
  costToMicros, effectiveUnitCostMicros, gainPercentToBasisPoints, purchaseSubtotalCents,
  quantityToMilli, salePriceCentsFromCostAndGain, sumSafeIntegers,
} from "../../electron/database/valueConverters.mjs";
import { normalizePurchaseDocument } from "../data/purchaseDocuments.js";
import { moneyToCents, optionalMoneyToCents } from "../data/paymentLogic.js";
import { scaledText } from "./catalogModel.js";

export const blankPurchaseLine = { productId: "", quantity: "", cost: "", discount: "", gain: "" };

export function purchaseLineDraft(product) {
  if (!product) return blankPurchaseLine;
  return {
    ...blankPurchaseLine,
    productId: product.id,
    quantity: product.unit_type === "unit" ? "1" : "",
    cost: scaledText(product.last_purchase_cost_micros, 1000000),
    gain: scaledText(product.gain_basis_points, 100),
  };
}

export function calculatePurchaseLine(line, product) {
  if (!product?.active) throw new Error("Elegí un producto activo.");
  const quantity = quantityToMilli(line.quantity, "Cantidad");
  if (!quantity || quantity < 0) throw new Error("La cantidad debe ser mayor que cero.");
  if (product.unit_type === "unit" && quantity % 1000 !== 0) throw new Error("Ingresá una cantidad entera.");
  const cost = costToMicros(line.cost, "Costo");
  if (cost == null) throw new Error("Ingresá el costo de factura.");
  const discount = line.discount.trim() ? moneyToCents(line.discount, "Descuento") : 0;
  const gross = purchaseSubtotalCents(quantity, cost);
  if (discount < 0 || discount > gross) throw new Error("El descuento no puede superar el subtotal ni ser negativo.");
  const gain = gainPercentToBasisPoints(line.gain, "Ganancia") ?? product.gain_basis_points;
  if (gain == null) throw new Error("Ingresá la ganancia sobre costo.");
  const subtotal = gross - discount;
  const lastCost = effectiveUnitCostMicros(quantity, subtotal);
  return {
    product_id: line.productId, quantity_milli: quantity, invoice_cost_micros: cost,
    discount_cents: discount, gain_basis_points: gain,
    subtotal, lastCost, price: salePriceCentsFromCostAndGain(lastCost, gain),
  };
}

export function describePurchaseLines(lines, products) {
  return lines.map((line) => {
    try {
      return { ...line, calculated: calculatePurchaseLine(line, products.get(line.productId)) };
    } catch (error) {
      return { ...line, error: error.message };
    }
  });
}

export function purchaseSubtotal(lines) {
  return sumSafeIntegers(lines.map((line) => line.calculated.subtotal), "Total de compra");
}

export function purchaseRequest(id, draft, lines) {
  const document = normalizePurchaseDocument(draft);
  const total = purchaseSubtotal(lines);
  const declared = optionalMoneyToCents(draft.declaredTotal, "Total declarado");
  if (declared != null && declared !== total) throw new Error("El total no coincide con el importe declarado.");
  return {
    p_request_id: id,
    p_supplier_id: draft.supplierId,
    p_document: {
      type: document.documentTypeCode, point: document.pointOfSaleNormalized, number: document.documentNumberNormalized,
      reference: document.externalReference, date: draft.date,
    },
    p_items: lines.map(({ calculated: { subtotal, lastCost, price, ...entry } }) => entry),
    p_total_cents: total,
    p_declared_cents: declared,
    p_note: draft.note.trim() || null,
  };
}
