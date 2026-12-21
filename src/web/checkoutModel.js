import { lineSubtotalCents, moneyToCents, quantityToMilli, sumSafeIntegers } from "../../electron/database/valueConverters.mjs";

const currency = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" });
const number = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 });
// Dates and times always in the shop's time zone, whatever the PC clock says.
export const businessDateTime = new Intl.DateTimeFormat("es-AR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires",
});
const quantityInput = new Intl.NumberFormat("es-AR", { useGrouping: false, maximumFractionDigits: 3 });
export const normalizeSearch = (text) => String(text ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

export function formatMoney(cents) {
  const amount = BigInt(cents);
  const pesos = amount / 100n;
  const fraction = (amount < 0n ? -amount : amount) % 100n;
  return currency.formatToParts(amount < 0n && pesos === 0n ? -0 : pesos)
    .map((part) => part.type === "fraction" ? String(fraction).padStart(2, "0") : part.value).join("");
}
export const formatQuantity = (milli) => number.format(milli / 1000);

export function matchProducts(products, query) {
  const term = normalizeSearch(query);
  if (!term) return products;
  // The internal code is hidden (new products store their id there): it only matches exactly.
  return products.filter((product) => [product.name, product.barcode]
    .some((value) => value && normalizeSearch(value).includes(term))
    || (product.code && normalizeSearch(product.code) === term));
}

export function exactScanProduct(matches, query) {
  const term = normalizeSearch(query);
  return term ? matches.find((product) => [product.code, product.barcode]
    .some((value) => value && normalizeSearch(value) === term)) : undefined;
}

export function scanProduct(matches, query, activeIndex = 0) {
  return query.trim() ? exactScanProduct(matches, query) ?? matches[activeIndex] ?? null : null;
}

export function parseVariableAmount(input) {
  const text = input.trim();
  if (/^\d+(?:[.,]\d{1,2})?$/.test(text)) {
    try {
      const cents = moneyToCents(text);
      if (cents > 0) return cents;
    } catch {
      throw new Error("El importe está fuera de rango.");
    }
  }
  throw new Error("Ingresá un importe mayor que cero con hasta dos decimales.");
}

// A weight can be a sum: adding the same product again leaves "0,300+" for the next weighing.
const weighings = (quantity) => quantity.split("+");

export const missingWeight = (quantity) => quantity.trim() === "" || quantity.trim().endsWith("+");

function weighedMilli(product, quantity) {
  const parts = product.unit_type === "kg" ? weighings(quantity) : [quantity];
  if (!parts.every((part) => /^\d+(?:[.,]\d{1,3})?$/.test(part.trim()))) throw new Error("Ingresá una cantidad con hasta tres decimales.");
  try {
    const milli = parts.map((part) => quantityToMilli(part, "Cantidad"));
    const total = sumSafeIntegers(milli, "Cantidad");
    return { total, positive: milli.every((part) => part > 0), subtotal: lineSubtotalCents(total, product.price_cents) };
  } catch {
    throw new Error("La cantidad es demasiado grande.");
  }
}

// Text to leave in the line when the same product is weighed again by hand.
export function nextWeighingText(product, quantity) {
  if (missingWeight(quantity)) return quantity;
  try {
    return `${quantityMilliText(BigInt(ticketItem(product, quantity).milli))}+`;
  } catch {
    return quantity;
  }
}

// Over the counter nobody sells 20 kg of one thing: "300" is almost always 300 grams.
const heavyKilos = 20;

export function heavyWeight(quantity) {
  const parts = weighings(quantity).map((part) => part.trim());
  if (!parts.some((part) => Number(part.replace(",", ".")) >= heavyKilos)) return null;
  const inGrams = parts.map((part) => /^\d{3,4}$/.test(part) ? quantityMilliText(BigInt(part)) : part);
  return { suggestion: inGrams.join("+") === parts.join("+") ? null : inGrams.join("+") };
}

export function ticketItem(product, quantity, variableAmount) {
  if (!product) throw new Error("El producto ya no está disponible.");
  if (product.unit_type === "variable") {
    if (!Number.isSafeInteger(variableAmount) || variableAmount <= 0) throw new Error("Volvé a agregar el artículo e ingresá el importe.");
    return { product, milli: 1000, subtotal: variableAmount, insufficient: false };
  }
  if (variableAmount != null) throw new Error("Cambió el tipo de producto. Quitalo y volvé a agregarlo.");
  const { total: milli, positive, subtotal } = weighedMilli(product, quantity);
  if (!positive) throw new Error("Ingresá una cantidad mayor que cero.");
  if (product.unit_type === "unit" && milli % 1000 !== 0) throw new Error("Ingresá una cantidad entera.");
  return {
    product,
    milli,
    subtotal,
    insufficient: product.stock_milli != null && product.stock_milli < milli,
  };
}

export function ticketSubtotal(items) {
  try {
    return sumSafeIntegers(items.map((item) => item.subtotal), "Subtotal");
  } catch {
    throw new Error("El total es demasiado grande.");
  }
}

function quantityMilliText(milli) {
  return `${milli / 1000n},${String(milli % 1000n).padStart(3, "0")}`;
}

// Scale labels print the amount in whole pesos, rounded half-up by the scale ($2.099,90 -> $2.100).
// A weight matches a label when its exact amount lies within half a peso of it:
// [label - $0,50, label + $0,49]. Caja always charges weight x current price, never the label.
const labelToleranceLow = 50n;
const labelToleranceHigh = 49n;

export function scaleAmountMatches(subtotalCents, amountCents) {
  return subtotalCents >= amountCents - Number(labelToleranceLow) && subtotalCents <= amountCents + Number(labelToleranceHigh);
}

// Grams whose half-up line subtotal falls in [lowCents, highCents]; one gram or null.
function uniqueGram(price, lowCents, highCents) {
  const low = lowCents * 1000n - 500n;
  const high = highCents * 1000n + 499n;
  const firstGram = low <= 0n ? 1n : (low + price - 1n) / price;
  const lastGram = high / price;
  if (firstGram !== lastGram || firstGram <= 0n || firstGram > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return firstGram;
}

export function inferScaleQuantity(product, amountCents) {
  const priceCents = product.price_cents;
  if (!Number.isSafeInteger(priceCents) || priceCents <= 0
    || !Number.isSafeInteger(amountCents) || amountCents <= 0) return null;

  const price = BigInt(priceCents);
  const amount = BigInt(amountCents);
  // An exact match to the cent wins; otherwise accept the weight the scale rounded to whole pesos.
  const gram = uniqueGram(price, amount, amount)
    ?? uniqueGram(price, amount - labelToleranceLow, amount + labelToleranceHigh);
  return gram == null ? null : quantityMilliText(gram);
}

export function scaleTicketQuantity(product, quantity, amountCents, previousQuantity) {
  const item = ticketItem(product, quantity);
  if (!scaleAmountMatches(item.subtotal, amountCents)) {
    throw new Error("El importe de la etiqueta no coincide con el peso y el precio vigente.");
  }
  if (previousQuantity == null) return quantity;

  const previous = ticketItem(product, previousQuantity);
  const combined = BigInt(sumSafeIntegers([previous.milli, item.milli], "Peso total"));
  const nextQuantity = quantityMilliText(combined);
  if (ticketItem(product, nextQuantity).subtotal !== ticketSubtotal([previous, item])) {
    throw new Error("El importe no coincide al sumar ambos pesos. Cargá esta etiqueta en otra venta.");
  }
  return nextQuantity;
}

export function stepTicketQuantity(milli, unitType, direction) {
  const next = milli + (unitType === "kg" ? 50 : 1000) * direction;
  if (next <= 0) return null;
  return quantityInput.format((Number.isSafeInteger(next) ? next : milli) / 1000);
}

export function checkoutRequest(requestId, items, plan, stockAcknowledged, reference = "", ownerSlot) {
  const [first, second] = plan.payments;
  return {
    p_request_id: requestId,
    p_items: items.map(({ product, milli, subtotal, insufficient, discount, promotion }) => ({
      product_id: product.id,
      quantity_milli: milli,
      ...(product.unit_type === "variable" ? { variable_amount_cents: subtotal } : { price_cents: product.price_cents }),
      stock_ack_milli: insufficient && stockAcknowledged ? product.stock_milli : null,
      // Only a line with a promotion carries these, so every other sale is sent exactly as before.
      ...(discount > 0 ? { discount_cents: discount, promotion_id: promotion.id } : {}),
    })),
    p_subtotal_cents: plan.subtotalCents,
    p_first_method: first.method,
    p_second_method: second?.method ?? null,
    p_first_base_cents: second ? first.baseAmountCents : null,
    p_cash_received_cents: !second && first.method === "cash" ? first.receivedAmountCents : null,
    p_reference: reference.trim() || null,
    p_owner_slot: ownerSlot,
  };
}
