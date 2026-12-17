export const PAYMENT_METHODS = [
  { key: "cash", label: "Efectivo" },
  { key: "transfer", label: "Transferencia" },
  { key: "debit", label: "Débito" },
  { key: "credit", label: "Crédito" },
  { key: "qr", label: "QR" },
];

export const PAYMENT_METHOD_LABELS = Object.fromEntries(PAYMENT_METHODS.map((method) => [method.key, method.label]));
export const DISCOUNT_THRESHOLD_CENTS = 4000000;
const DISCOUNT_METHODS = new Set(["cash", "transfer"]);
const SURCHARGE_METHOD = "credit";

export function centsToMoney(cents) {
  assertSafeCents(cents, "amount");
  return cents / 100;
}

export function moneyToCents(value, field = "amount") {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${field} inválido.`);
    return assertSafeCents(Math.round(value * 100), field);
  }
  if (typeof value !== "string") throw new Error(`${field} inválido.`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} vacío.`);
  const normalized = trimmed.includes(",")
    ? trimmed.replace(/\$/g, "").replace(/\s/g, "").replace(/\./g, "").replace(",", ".")
    : trimmed.replace(/\$/g, "").replace(/\s/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) throw new Error(`${field} inválido.`);
  const [integerPart, decimalPart = ""] = normalized.split(".");
  const sign = integerPart.startsWith("-") ? -1 : 1;
  const absoluteInteger = integerPart.replace("-", "");
  const cents = Number(absoluteInteger) * 100 + Number(decimalPart.padEnd(2, "0"));
  return assertSafeCents(sign * cents, field);
}

export function optionalMoneyToCents(value, field = "amount") {
  if (value == null || value === "") return null;
  return moneyToCents(value, field);
}

export function assertSafeCents(cents, field) {
  if (!Number.isInteger(cents) || !Number.isSafeInteger(cents)) throw new Error(`${field} fuera de rango.`);
  return cents;
}

/** Cart quantity (kg or units) as integer thousandths. */
export function quantityToMilli(qty) {
  const milli = Math.round(Number(qty) * 1000);
  if (!Number.isSafeInteger(milli)) throw new Error("Cantidad inválida.");
  return milli;
}

/** Line total in cents: quantity × unit price, rounded half-up once per line (same rule as SQLite). */
export function saleLineCents({ quantityMilli, unitPriceCents }) {
  assertSafeCents(unitPriceCents, "precio");
  if (!Number.isSafeInteger(quantityMilli)) throw new Error("Cantidad inválida.");
  const product = quantityMilli * unitPriceCents;
  if (!Number.isSafeInteger(product)) throw new Error("importe del producto fuera de rango.");
  return assertSafeCents(Math.round(product / 1000), "importe del producto");
}

/** Cart subtotal in cents from UI items ({ qty, unitPrice }). */
export function saleItemsSubtotalCents(items) {
  return items.reduce((sum, item) => sum + saleLineCents({
    quantityMilli: quantityToMilli(item.qty),
    unitPriceCents: moneyToCents(item.unitPrice, "precio"),
  }), 0);
}

function methodLabel(method) {
  return PAYMENT_METHOD_LABELS[method] ?? method;
}

function requireMethod(method, field) {
  if (!PAYMENT_METHOD_LABELS[method]) throw new Error(`${field} inválido.`);
  return method;
}

function applyAdjustments(payments) {
  const eligibleBaseCents = payments
    .filter((payment) => DISCOUNT_METHODS.has(payment.method))
    .reduce((sum, payment) => sum + payment.baseAmountCents, 0);

  return payments.map((payment) => {
    let adjustmentCents = 0;
    if (DISCOUNT_METHODS.has(payment.method) && eligibleBaseCents >= DISCOUNT_THRESHOLD_CENTS) {
      adjustmentCents = -Math.round(payment.baseAmountCents / 10);
    }
    if (payment.method === SURCHARGE_METHOD) {
      adjustmentCents = Math.round(payment.baseAmountCents / 10);
    }
    return {
      ...payment,
      label: methodLabel(payment.method),
      adjustmentCents,
      payableAmountCents: payment.baseAmountCents + adjustmentCents,
    };
  });
}

function finalizePlan(subtotalCents, payments, { cashReceivedCents = null, trackCashReceived = false } = {}) {
  const adjustedPayments = applyAdjustments(payments).map((payment) => {
    if (payment.method !== "cash" || !trackCashReceived) return payment;
    const received = cashReceivedCents ?? payment.payableAmountCents;
    return {
      ...payment,
      receivedAmountCents: received,
      changeCents: received - payment.payableAmountCents,
    };
  });

  const baseSum = adjustedPayments.reduce((sum, payment) => sum + payment.baseAmountCents, 0);
  const totalCents = adjustedPayments.reduce((sum, payment) => sum + payment.payableAmountCents, 0);
  const rawDiscountCents = -adjustedPayments.filter((payment) => payment.adjustmentCents < 0).reduce((sum, payment) => sum + payment.adjustmentCents, 0);
  const discountCents = Object.is(rawDiscountCents, -0) ? 0 : rawDiscountCents;
  const surchargeCents = adjustedPayments.filter((payment) => payment.adjustmentCents > 0).reduce((sum, payment) => sum + payment.adjustmentCents, 0);

  if (baseSum !== subtotalCents) throw new Error("La suma de las partes no coincide con el subtotal.");
  if (totalCents !== subtotalCents - discountCents + surchargeCents) throw new Error("El total calculado no coincide con los medios de pago.");

  const cashPayment = adjustedPayments.find((payment) => payment.method === "cash");
  if (cashPayment && cashPayment.receivedAmountCents < cashPayment.payableAmountCents) {
    throw new Error("El dinero recibido en efectivo no alcanza.");
  }

  return {
    subtotalCents,
    discountCents,
    surchargeCents,
    totalCents,
    totalToCharge: centsToMoney(totalCents),
    discount: centsToMoney(discountCents),
    surcharge: centsToMoney(surchargeCents),
    method: adjustedPayments.length === 1 ? adjustedPayments[0].label : "Pago combinado",
    payments: adjustedPayments,
  };
}

export function buildSinglePaymentPlan({ subtotalCents, method, cashReceivedCents = null }) {
  assertSafeCents(subtotalCents, "subtotal");
  if (subtotalCents <= 0) throw new Error("El subtotal debe ser mayor que cero.");
  requireMethod(method, "Método");
  return finalizePlan(subtotalCents, [{ method, baseAmountCents: subtotalCents }], {
    cashReceivedCents,
    trackCashReceived: method === "cash",
  });
}

export function buildCombinedPaymentPlan({ subtotalCents, firstMethod, secondMethod, firstAmountCents }) {
  assertSafeCents(subtotalCents, "subtotal");
  assertSafeCents(firstAmountCents, "primer importe");
  requireMethod(firstMethod, "Primer método");
  requireMethod(secondMethod, "Segundo método");
  if (firstMethod === secondMethod) throw new Error("Elegí dos medios diferentes.");
  if (subtotalCents <= 0) throw new Error("El subtotal debe ser mayor que cero.");
  if (firstAmountCents <= 0) throw new Error("El primer importe debe ser mayor que cero.");
  if (firstAmountCents >= subtotalCents) throw new Error("El primer importe debe ser menor que el subtotal.");
  const secondAmountCents = subtotalCents - firstAmountCents;
  if (secondAmountCents <= 0) throw new Error("El segundo importe debe ser mayor que cero.");
  return finalizePlan(subtotalCents, [
    { method: firstMethod, baseAmountCents: firstAmountCents },
    { method: secondMethod, baseAmountCents: secondAmountCents },
  ]);
}

export function validatePaymentPlan(plan) {
  if (!plan || !Array.isArray(plan.payments) || plan.payments.length < 1 || plan.payments.length > 2) {
    throw new Error("El plan debe tener uno o dos medios de pago.");
  }
  const methods = new Set(plan.payments.map((payment) => payment.method));
  if (methods.size !== plan.payments.length) throw new Error("No se pueden repetir medios de pago.");
  const baseSum = plan.payments.reduce((sum, payment) => sum + payment.baseAmountCents, 0);
  const payableSum = plan.payments.reduce((sum, payment) => sum + payment.payableAmountCents, 0);
  if (baseSum !== plan.subtotalCents) throw new Error("La suma base no coincide con el subtotal.");
  if (payableSum !== plan.totalCents) throw new Error("La suma cobrada no coincide con el total.");
  plan.payments.forEach((payment) => {
    assertSafeCents(payment.baseAmountCents, "base");
    assertSafeCents(payment.adjustmentCents, "ajuste");
    assertSafeCents(payment.payableAmountCents, "importe");
    if (payment.baseAmountCents <= 0) throw new Error("Los importes deben ser mayores que cero.");
    if (payment.method === "cash" && payment.receivedAmountCents != null && payment.receivedAmountCents < payment.payableAmountCents) {
      throw new Error("El dinero recibido en efectivo no alcanza.");
    }
  });
  return plan;
}
