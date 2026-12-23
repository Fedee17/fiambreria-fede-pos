// Figures of a cash closing derived from what the operator types. Same rules as pos_private.close_cash.
import { formatMoney } from "./checkoutModel.js";
import { parseMoneyCents } from "./numberInput.js";

export const movementLabels = {
  withdrawal: "Retiro",
  supplier_payment: "Pago a proveedor",
  expense: "Gasto",
  income: "Ingreso",
};

export const movementTotals = {
  withdrawal: "Retiros",
  supplier_payment: "Pagos a proveedores",
  expense: "Gastos",
  income: "Ingresos",
};

export const movementOrder = ["withdrawal", "supplier_payment", "expense", "income"];
export const moneyOut = new Set(["withdrawal", "supplier_payment", "expense"]);

// Bills are counted in units; coins are an amount. Returns cents (null while nothing was typed),
// or throws with the field to review.
export function countedBills(bills, coinsText, billValues) {
  if (billValues.every((value) => !String(bills[value] ?? "").trim()) && !String(coinsText ?? "").trim()) return { cents: null };
  let cents = 0;
  const counts = {};
  for (const value of billValues) {
    const text = String(bills[value] ?? "").trim();
    if (!text) continue;
    if (!/^\d{1,6}$/.test(text)) throw new Error(`Revisá la cantidad de billetes de $${value.toLocaleString("es-AR")}.`);
    const count = Number(text);
    if (count) counts[value] = count;
    cents += count * value * 100;
  }
  const coins = parseMoneyCents(coinsText, "las monedas") ?? 0;
  if (coins) counts.coins = coins;
  return { cents: cents + coins, counts };
}

// An amount ready to edit: "10.000,00".
export const moneyInput = (cents) => formatMoney(cents).replace(/[^\d.,]/g, "");

// What stays in the drawer by default: the fund it started with, if that much was counted.
export const defaultLeft = (openingCents, countedCents) => Math.max(0, Math.min(openingCents, countedCents));

export const methodDifferences = (figures, methods) => methods ? figures.methods
  .filter(({ method }) => method !== "cash" && methods[method] != null)
  .map(({ method, paid_cents, refunded_cents }) => ({ method, cents: methods[method] - (paid_cents - refunded_cents) }))
  .filter(({ cents }) => cents) : [];

export function closingPlan({ settings, figures }, form) {
  const counted = settings.cash_count === "bills"
    ? countedBills(form.bills, form.coins, settings.bill_values)
    : { cents: parseMoneyCents(form.counted, "el efectivo contado"), counts: null };
  if (counted.cents == null) return null;
  const left = form.left === null ? defaultLeft(figures.opening_cents, counted.cents) : parseMoneyCents(form.left, "lo que queda en caja") ?? 0;
  if (left > counted.cents) throw new Error("No puede quedar más de lo que se contó.");
  const others = figures.methods.filter(({ method }) => method !== "cash");
  const methods = settings.check_methods ? Object.fromEntries(others.map(({ method, paid_cents, refunded_cents }) => [method,
    form.methods[method] == null ? paid_cents - refunded_cents : parseMoneyCents(form.methods[method], "el importe") ?? 0])) : null;
  return {
    counted_cents: counted.cents,
    bills: counted.counts,
    methods,
    left_cents: left,
    taken_cents: counted.cents - left,
    difference_cents: counted.cents - figures.expected_cash_cents,
  };
}
