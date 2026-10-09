import { createHash } from "node:crypto";
import { buildSinglePaymentPlan, buildCombinedPaymentPlan } from "../../src/data/paymentLogic.js";

export const fingerprint = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function plain(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Datos inválidos.");
  return value;
}
export function text(value, max = 180) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("Texto inválido.");
  return value.trim();
}
export function integer(value, min = 0, max = 100_000_000_00) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error("Importe o identificador inválido.");
  return value;
}
export function validCuit(value) {
  if (!/^\d{11}$/.test(value)) return false;
  const digits = [...value].map(Number);
  const sum = [5,4,3,2,7,6,5,4,3,2].reduce((n,w,i) => n + w * digits[i], 0);
  let check = 11 - sum % 11;
  if (check === 11) check = 0;
  if (check === 10) check = 9;
  return digits[10] === check;
}
export function buildPreview(db, input, config = {}) {
  plain(input);
  const checkoutId = text(input.checkoutId, 100);
  if (!/^[a-zA-Z0-9_-]+$/.test(checkoutId)) throw new Error("Identificador de venta inválido.");
  if (!["A", "B"].includes(input.invoiceType)) throw new Error("Elegí Factura A o B.");
  const sale = plain(input.sale);
  const owner = text(sale.owner);
  if (!Array.isArray(sale.items) || !sale.items.length || sale.items.length > 500) throw new Error("La venta debe contener productos.");
  const blockers = [];
  const items = sale.items.map((item) => {
    const productId = text(item.productId, 100);
    const product = db.prepare("SELECT * FROM products WHERE id = ?").get(productId);
    if (!product || !product.active) throw new Error("Hay un producto inexistente o inactivo.");
    const quantityMilli = integer(Math.round(Number(item.qty) * 1000), 1, 10_000_000);
    if (Math.abs(quantityMilli / 1000 - Number(item.qty)) > 0.00000001) throw new Error("Cantidad inválida.");
    if (product.unit_type === "unit" && quantityMilli % 1000) throw new Error("La cantidad de unidades debe ser entera.");
    const unitPriceCents = integer(Math.round(Number(item.unitPrice) * 100));
    // Variable-price products require an explicit entered price; fixed products use the current master price.
    if (product.unit_type !== "variable" && product.sale_price_cents !== unitPriceCents) throw new Error("Cambió el precio del producto. Revisá el pago.");
    const totalCents = integer(Math.round(quantityMilli * unitPriceCents / 1000), 1);
    const profile = db.prepare("SELECT * FROM product_fiscal_profiles WHERE product_id = ?").get(productId);
    if (!profile?.reviewed_at) blockers.push("Falta clasificación fiscal revisada: " + product.name + ".");
    if (profile && profile.price_includes_tax !== 1) blockers.push("Debe validarse el criterio de precio final con impuestos: " + product.name + ".");
    return { productId, name: product.name, unitType: product.unit_type, quantityMilli, unitPriceCents, totalCents, profile: profile ? { treatment: profile.treatment, vatId: profile.vat_id, rateBasisPoints: profile.rate_basis_points, reviewedAt: profile.reviewed_at } : null };
  });
  const subtotalCents = integer(items.reduce((sum, item) => sum + item.totalCents, 0), 1);
  const supplied = plain(input.payment);
  if (!Array.isArray(supplied.payments) || ![1,2].includes(supplied.payments.length)) throw new Error("Pago inválido.");
  const parts = supplied.payments;
  const payment = parts.length === 1
    ? buildSinglePaymentPlan({ subtotalCents, method: parts[0].method, cashReceivedCents: parts[0].receivedAmountCents ?? null })
    : buildCombinedPaymentPlan({ subtotalCents, firstMethod: parts[0].method, secondMethod: parts[1].method, firstAmountCents: parts[0].baseAmountCents });
  if (payment.totalCents !== supplied.totalCents || payment.subtotalCents !== supplied.subtotalCents ||
      payment.payments.some((part,i) => part.payableAmountCents !== parts[i].payableAmountCents)) throw new Error("Los importes del pago cambiaron. Volvé a calcularlos.");
  const receiverInput = plain(input.receiver);
  const receiver = {
    name: typeof receiverInput.name === "string" ? receiverInput.name.trim().slice(0,180) : "",
    address: typeof receiverInput.address === "string" ? receiverInput.address.trim().slice(0,240) : "",
    docType: receiverInput.docType === "" ? null : Number(receiverInput.docType),
    docNumber: String(receiverInput.docNumber ?? "").trim(),
    vatConditionId: receiverInput.vatConditionId === "" ? null : Number(receiverInput.vatConditionId),
  };
  if (!receiver.name || !receiver.address) blockers.push("Completá nombre o razón social y domicilio del receptor.");
  if (![80,96].includes(receiver.docType) || !/^\d{7,11}$/.test(receiver.docNumber)) blockers.push("Identificá al receptor con CUIT o DNI. El receptor sin identificar queda fuera de esta etapa.");
  if (receiver.docType === 80 && !validCuit(receiver.docNumber)) blockers.push("El CUIT del receptor no es válido.");
  if (input.invoiceType === "A" && receiver.docType !== 80) blockers.push("Factura A requiere CUIT del receptor.");
  const allowedConditions = config.receiverConditions?.[input.invoiceType] ?? [];
  if (!allowedConditions.some((condition) => condition.id === receiver.vatConditionId)) blockers.push("Falta validar la condición de IVA del receptor para esta clase de factura.");
  if (!["homologation","production"].includes(config.environment)) blockers.push("Falta configurar el entorno fiscal.");
  if (config.service !== "wsfev1") blockers.push("Falta confirmar con el contador el servicio fiscal aplicable.");
  if (!validCuit(config.issuer?.cuit ?? "") || !config.issuer?.name || !config.issuer?.address || !config.issuer?.vatCondition || !config.issuer?.grossIncome || !config.issuer?.activityStart) blockers.push("Faltan datos fiscales completos del emisor.");
  if (!Number.isInteger(config.pointOfSale) || config.pointOfSale < 1 || config.pointOfSale > 99999) blockers.push("Falta el punto de venta habilitado para este entorno.");
  if (config.taxPolicyReviewed !== true) blockers.push("El contador debe validar IVA, descuentos, recargos, tributos y redondeo.");
  // Adjustments across mixed rates require a reviewed allocation policy, not an inferred distribution.
  if (payment.discountCents || payment.surchargeCents) blockers.push("La distribución fiscal de descuentos o recargos todavía requiere implementación y validación.");
  if (config.otherTaxesConfirmedAbsent !== true) blockers.push("Falta confirmar si corresponden otros tributos o percepciones.");
  const tax = { netCents: 0, exemptCents: 0, nonTaxedCents: 0, vatCents: 0, otherTaxesCents: 0, vat: [] };
  for (const item of items) {
    const p = item.profile;
    if (!p) continue;
    if (p.treatment === "taxed" && Number.isInteger(p.vatId) && Number.isInteger(p.rateBasisPoints) && p.rateBasisPoints >= 0 && p.rateBasisPoints <= 10000 &&
        config.vatRates?.some((r) => r.id === p.vatId && r.rateBasisPoints === p.rateBasisPoints)) {
      const base = Math.round(item.totalCents * 10000 / (10000 + p.rateBasisPoints));
      const vat = item.totalCents - base;
      item.tax = { netCents: base, vatCents: vat, vatId: p.vatId };
      tax.netCents += base; tax.vatCents += vat;
      let group = tax.vat.find((r) => r.id === p.vatId);
      if (!group) tax.vat.push(group = { id: p.vatId, baseCents: 0, amountCents: 0 });
      group.baseCents += base; group.amountCents += vat;
    } else if (p.treatment === "exempt") tax.exemptCents += item.totalCents;
    else if (p.treatment === "non_taxed") tax.nonTaxedCents += item.totalCents;
    else blockers.push("Falta alícuota y código ARCA validado: " + item.name + ".");
  }
  if (tax.netCents + tax.exemptCents + tax.nonTaxedCents + tax.vatCents !== payment.totalCents) blockers.push("No está conciliado el desglose impositivo con el total a cobrar.");
  const snapshot = { checkoutId, invoiceType: input.invoiceType, owner, reference: String(sale.customer ?? "").slice(0,180), visibleNumber: String(sale.id ?? "").slice(0,50), items, payment, receiver, tax,
    environment: config.environment ?? "unconfigured", issuer: config.issuer ?? null, pointOfSale: config.pointOfSale ?? null,
    service: config.service ?? null, currency: "PES", exchangeRate: 1 };
  return { snapshot, hash: fingerprint(snapshot), blockers: [...new Set(blockers)] };
}

