// Numbers typed by the operator, in Argentine format: comma for decimals, dot for thousands.
// Never rounds silently: extra decimals or an ambiguous dot are rejected with a clear message.

const thousands = /^\d{1,3}(\.\d{3})+$/;

function parseArgentineDecimal(value, decimals, label) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim().replace(/\$/g, "").replace(/\s/g, "");
  if (!raw) return null;
  let integerPart;
  let fraction = "";
  if (raw.includes(",")) {
    const parts = raw.split(",");
    if (parts.length !== 2 || !/^\d*$/.test(parts[1])) throw new Error(`Revisá ${label}.`);
    if (!/^\d+$/.test(parts[0]) && !thousands.test(parts[0])) throw new Error(`Revisá ${label}.`);
    integerPart = parts[0].replace(/\./g, "");
    fraction = parts[1];
  } else if (raw.includes(".")) {
    if (thousands.test(raw)) {
      // "12.345" can't be a decimal amount of money (only two decimals), so the dot groups thousands.
      // For quantities and costs it could mean either, so the operator must write it unambiguously.
      if (decimals >= 3) {
        throw new Error(`En ${label}, escribí los decimales con coma (por ejemplo 1,5) y los miles sin punto.`);
      }
      integerPart = raw.replace(/\./g, "");
    } else if (/^\d+\.\d+$/.test(raw)) {
      [integerPart, fraction] = raw.split(".");
    } else {
      throw new Error(`Revisá ${label}.`);
    }
  } else if (/^\d+$/.test(raw)) {
    integerPart = raw;
  } else {
    throw new Error(`Revisá ${label}.`);
  }
  if (fraction.length > decimals) {
    throw new Error(decimals ? `${capitalize(label)} admite hasta ${decimals} decimales.` : `${capitalize(label)} no admite decimales.`);
  }
  const scaled = BigInt(integerPart || "0") * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
  const number = Number(scaled);
  if (!Number.isSafeInteger(number)) throw new Error(`${capitalize(label)} es demasiado grande.`);
  return number;
}

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

export const parseMoneyCents = (value, label = "el importe") => parseArgentineDecimal(value, 2, label);
export const parseQuantityMilli = (value, label = "la cantidad") => parseArgentineDecimal(value, 3, label);
export const parseCostMicros = (value, label = "el costo") => parseArgentineDecimal(value, 6, label);
export const parseGainBasisPoints = (value, label = "la ganancia") => parseArgentineDecimal(value, 2, label);
