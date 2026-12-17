export const QUANTITY_SCALE = 1000;
export const COST_SCALE = 1000000;
export const MONEY_SCALE = 100;
export const GAIN_PERCENT_SCALE = 100;
export const MAX_SAFE_COST = Math.floor(Number.MAX_SAFE_INTEGER / COST_SCALE);

export function nowIso() {
  return new Date().toISOString();
}

export function requireString(value, field) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`${field} is required.`);
  return text;
}

export function optionalString(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

export function booleanToInteger(value) {
  return value ? 1 : 0;
}

export function integerToBoolean(value) {
  return value === 1;
}

function decimalToScaledInteger(value, scale, field, { allowNegative = false } = {}) {
  if (value === null || value === undefined || value === "") return null;
  const raw = String(value).trim();
  const clean = raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw;
  if (!/^-?\d+(\.\d+)?$/.test(clean)) throw new Error(`${field} must be a finite number.`);
  const negative = clean.startsWith("-");
  if (negative && !allowNegative) throw new Error(`${field} cannot be negative.`);
  const unsigned = negative ? clean.slice(1) : clean;
  const [integerPart, fractionPart = ""] = unsigned.split(".");
  const scaleText = String(scale);
  const decimals = scaleText.length - 1;
  const paddedFraction = `${fractionPart}${"0".repeat(decimals + 1)}`;
  const kept = paddedFraction.slice(0, decimals) || "0";
  const roundDigit = Number(paddedFraction[decimals] ?? "0");
  let scaled = BigInt(integerPart || "0") * BigInt(scale) + BigInt(kept);
  if (roundDigit >= 5) scaled += 1n;
  if (negative) scaled *= -1n;
  const number = Number(scaled);
  if (!Number.isSafeInteger(number)) throw new Error(`${field} is outside the safe integer range.`);
  return number;
}

function divideRoundHalfUp(numerator, denominator, field) {
  const top = BigInt(numerator);
  const bottom = BigInt(denominator);
  if (bottom <= 0n) throw new Error(`${field} has an invalid divisor.`);
  const rounded = (top + bottom / 2n) / bottom;
  const number = Number(rounded);
  if (!Number.isSafeInteger(number)) throw new Error(`${field} is outside the safe integer range.`);
  return number;
}

export function moneyToCents(value, field = "money") {
  return decimalToScaledInteger(value, MONEY_SCALE, field);
}

export function centsToMoney(value) {
  return value === null || value === undefined ? null : value / 100;
}

export function quantityToMilli(value, field = "quantity", options = {}) {
  return decimalToScaledInteger(value, QUANTITY_SCALE, field, options);
}

export function milliToQuantity(value) {
  return value === null || value === undefined ? null : value / QUANTITY_SCALE;
}

export function costToMicros(value, field = "cost") {
  return decimalToScaledInteger(value, COST_SCALE, field);
}

export function microsToCost(value) {
  if (value === null || value === undefined) return null;
  const integer = Number(value);
  if (!Number.isSafeInteger(integer)) throw new Error("cost micros must be a safe integer.");
  return integer / COST_SCALE;
}

export function lineSubtotalCents(quantityMilli, unitPriceCents) {
  return divideRoundHalfUp(BigInt(quantityMilli) * BigInt(unitPriceCents), QUANTITY_SCALE, "line subtotal");
}

export function purchaseSubtotalCents(quantityMilli, unitCostMicros, discountCents = 0) {
  const gross = divideRoundHalfUp(BigInt(quantityMilli) * BigInt(unitCostMicros), BigInt(QUANTITY_SCALE) * BigInt(COST_SCALE / MONEY_SCALE), "purchase subtotal");
  return Math.max(0, gross - discountCents);
}

export function weightedAverageMicros(stockBeforeMilli, averageCostBeforeMicros, quantityMilli, purchaseCostMicros) {
  if ((stockBeforeMilli ?? 0) <= 0) return purchaseCostMicros;
  const numerator = BigInt(stockBeforeMilli) * BigInt(averageCostBeforeMicros) + BigInt(quantityMilli) * BigInt(purchaseCostMicros);
  return divideRoundHalfUp(numerator, BigInt(stockBeforeMilli) + BigInt(quantityMilli), "weighted average cost");
}

export function gainPercentToBasisPoints(value, field = "gainPercent") {
  return decimalToScaledInteger(value, GAIN_PERCENT_SCALE, field);
}

export function basisPointsToGainPercent(value) {
  return value === null || value === undefined ? null : value / GAIN_PERCENT_SCALE;
}

export function effectiveUnitCostMicros(quantityMilli, subtotalCents) {
  if (!quantityMilli || quantityMilli <= 0) throw new Error("quantity must be greater than zero.");
  return divideRoundHalfUp(BigInt(subtotalCents) * BigInt(COST_SCALE / MONEY_SCALE) * BigInt(QUANTITY_SCALE), quantityMilli, "effective unit cost");
}

export function salePriceCentsFromCostAndGain(costMicros, gainBasisPoints) {
  if (costMicros === null || costMicros === undefined) return null;
  if (gainBasisPoints === null || gainBasisPoints === undefined) return null;
  if (costMicros < 0) throw new Error("cost cannot be negative.");
  if (gainBasisPoints < 0) throw new Error("gain percent cannot be negative.");
  const factor = BigInt(GAIN_PERCENT_SCALE * 100 + gainBasisPoints);
  const denominator = BigInt(GAIN_PERCENT_SCALE * 100) * BigInt(COST_SCALE / MONEY_SCALE);
  return divideRoundHalfUp(BigInt(costMicros) * factor, denominator, "sale price");
}

export function assertAllowed(value, allowed, field) {
  if (!allowed.includes(value)) throw new Error(`${field} has an invalid value.`);
  return value;
}

/**
 * A statement prepared on each use, against whatever connection `database` resolves to now.
 * Repositories live as long as the app; a restore reopens SQLite and finalizes old statements.
 */
export function preparedOnUse(database, sql) {
  return {
    get: (...params) => database.prepare(sql).get(...params),
    all: (...params) => database.prepare(sql).all(...params),
    run: (...params) => database.prepare(sql).run(...params),
  };
}

export function runInTransaction(database, work) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
