import { lineSubtotalCents, quantityToMilli, sumSafeIntegers } from "../../electron/database/valueConverters.mjs";
import {
  buildCombinedPaymentPlan, buildSinglePaymentPlan, moneyToCents, optionalMoneyToCents,
} from "../data/paymentLogic.js";

const currency = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" });
const number = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 });
export const normalizeSearch = (text) => String(text ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

export function formatMoney(cents) {
  const amount = BigInt(cents);
  const pesos = amount / 100n;
  const fraction = (amount < 0n ? -amount : amount) % 100n;
  return currency.formatToParts(amount < 0n && pesos === 0n ? -0 : pesos)
    .map((part) => part.type === "fraction" ? String(fraction).padStart(2, "0") : part.value).join("");
}
export const formatQuantity = (milli) => number.format(milli / 1000);
export const defaultPayment = { first: "cash", second: "transfer", combined: false, firstAmount: "", cashReceived: "" };

export function matchProducts(products, query) {
  const term = normalizeSearch(query);
  if (!term) return products;
  return products.filter((product) => [product.name, product.code, product.barcode]
    .some((value) => value && normalizeSearch(value).includes(term)));
}

export function scanProduct(matches, query) {
  if (!query.trim()) return null;
  return matches.find((product) => [product.code, product.barcode]
    .some((value) => value && normalizeSearch(value) === normalizeSearch(query))) ?? (matches.length === 1 ? matches[0] : null);
}

export function ticketItem(product, quantity) {
  if (!product) throw new Error("El producto ya no está disponible.");
  if (!/^\d+(?:[.,]\d{1,3})?$/.test(quantity.trim())) throw new Error("Ingresá una cantidad con hasta tres decimales.");
  const milli = quantityToMilli(quantity, "Cantidad");
  if (milli <= 0) throw new Error("Ingresá una cantidad mayor que cero.");
  if (product.unit_type === "unit" && milli % 1000 !== 0) throw new Error("Ingresá una cantidad entera.");
  return {
    product,
    milli,
    subtotal: lineSubtotalCents(milli, product.price_cents),
    insufficient: product.stock_milli != null && product.stock_milli < milli,
  };
}

export function ticketSubtotal(items) {
  return sumSafeIntegers(items.map((item) => item.subtotal), "Subtotal");
}

export function paymentPlan(subtotalCents, payment) {
  return payment.combined
    ? buildCombinedPaymentPlan({
      subtotalCents, firstMethod: payment.first, secondMethod: payment.second,
      firstAmountCents: moneyToCents(payment.firstAmount, "Primer importe"),
    })
    : buildSinglePaymentPlan({
      subtotalCents, method: payment.first,
      cashReceivedCents: payment.first === "cash" ? optionalMoneyToCents(payment.cashReceived, "Dinero recibido") : null,
    });
}

export function checkoutRequest(requestId, items, payment, plan, stockAcknowledged, reference = "") {
  return {
    p_request_id: requestId,
    p_items: items.map(({ product, milli, insufficient }) => ({
      product_id: product.id,
      quantity_milli: milli,
      price_cents: product.price_cents,
      stock_ack_milli: insufficient && stockAcknowledged ? product.stock_milli : null,
    })),
    p_subtotal_cents: plan.subtotalCents,
    p_first_method: plan.payments[0].method,
    p_second_method: plan.payments[1]?.method ?? null,
    p_first_base_cents: payment.combined ? plan.payments[0].baseAmountCents : null,
    p_cash_received_cents: !payment.combined && payment.first === "cash" ? plan.payments[0].receivedAmountCents : null,
    p_reference: reference.trim() || null,
  };
}
