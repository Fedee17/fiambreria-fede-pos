export const PURCHASE_DOCUMENT_TYPES = [
  { code: "invoice_a", label: "Factura A", fiscal: true },
  { code: "invoice_b", label: "Factura B", fiscal: true },
  { code: "invoice_c", label: "Factura C", fiscal: true },
  { code: "invoice_m", label: "Factura M", fiscal: true },
  { code: "ticket_invoice", label: "Ticket factura", fiscal: true },
  { code: "delivery_note", label: "Remito", fiscal: false },
  { code: "other", label: "Otro", fiscal: false },
];

export function getPurchaseDocumentType(code) {
  return PURCHASE_DOCUMENT_TYPES.find((type) => type.code === code) ?? null;
}

function onlyDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

export function normalizePurchaseDocument(purchase) {
  const requestedType = purchase.documentTypeCode ?? purchase.docType ?? "invoice_a";
  const type = getPurchaseDocumentType(requestedType);
  if (!type) throw new Error("Elegí un tipo de comprobante válido.");
  const externalReference = String(purchase.externalReference ?? purchase.reference ?? "").trim();
  const otherDescription = String(purchase.otherDescription ?? "").trim();
  if (type.fiscal) {
    const point = onlyDigits(purchase.pointOfSale ?? purchase.point);
    const number = onlyDigits(purchase.documentNumber ?? purchase.number);
    if (!/^\d{1,5}$/.test(point)) throw new Error("El punto de venta debe tener de 1 a 5 dígitos.");
    if (!/^\d{1,8}$/.test(number)) throw new Error("El número debe tener de 1 a 8 dígitos.");
    const pointOfSaleNormalized = point.padStart(5, "0");
    const documentNumberNormalized = number.padStart(8, "0");
    return {
      documentTypeCode: type.code,
      documentTypeLabel: type.label,
      pointOfSaleNormalized,
      documentNumberNormalized,
      externalReference: null,
      documentSnapshot: `${type.label} ${pointOfSaleNormalized}-${documentNumberNormalized}`,
    };
  }
  const reference = type.code === "other" ? otherDescription : externalReference;
  if (!reference) throw new Error(type.code === "other" ? "Describí el comprobante Otro." : "Ingresá una referencia externa.");
  const normalizedReference = reference.replace(/\s+/g, " ");
  if (normalizedReference.length > 80) {
    throw new Error(type.code === "other"
      ? "La descripción del comprobante Otro no puede superar 80 caracteres."
      : "La referencia externa no puede superar 80 caracteres.");
  }
  return {
    documentTypeCode: type.code,
    documentTypeLabel: type.code === "other" ? `Otro: ${normalizedReference}` : type.label,
    pointOfSaleNormalized: null,
    documentNumberNormalized: null,
    externalReference: normalizedReference.toUpperCase(),
    documentSnapshot: `${type.code === "other" ? "Otro" : type.label} ${normalizedReference}`,
  };
}

export function purchaseDocumentDisplay(purchase) {
  if (purchase.pointOfSaleNormalized && purchase.documentNumberNormalized) {
    return `${purchase.pointOfSaleNormalized}-${purchase.documentNumberNormalized}`;
  }
  if (purchase.externalReference) return purchase.externalReference;
  return [purchase.point, purchase.number].filter(Boolean).join("-");
}
