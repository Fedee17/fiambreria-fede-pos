// The observed label layout is prefix, five PLU digits, six whole-peso digits, and EAN-13 check digit.
export function readScaleLabel(query) {
  const code = query.trim();
  const match = /^2(\d{5})(\d{6})(\d)$/.exec(code);
  if (!match) return null;

  const [, plu, amount, checkDigit] = match;
  const sum = [...code.slice(0, 12)].reduce((total, digit, index) =>
    total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  if ((10 - sum % 10) % 10 !== Number(checkDigit)) {
    throw new Error("El código de la etiqueta es inválido. Volvé a escanearlo.");
  }
  const amountCents = Number(amount) * 100;
  if (amountCents === 0 || plu === "00000") throw new Error("La etiqueta no indica un producto y un importe válidos.");
  return { plu, amountCents };
}

export function scaleProduct(products, plu) {
  const code = `TEST-PLU-${plu}`;
  const product = products.find((entry) => entry.code === code);
  if (product?.unit_type !== "kg") throw new Error(`No hay un producto por kilo asociado al PLU ${plu}.`);
  return product;
}
