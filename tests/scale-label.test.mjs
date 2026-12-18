import assert from "node:assert/strict";
import test from "node:test";
import { exactScanProduct, inferScaleQuantity, scaleTicketQuantity, ticketItem } from "../src/web/checkoutModel.js";
import { readScaleLabel, scaleProduct } from "../src/web/scaleLabel.js";

// TEST barcode with synthetic PLU 99991 and label amount $240.
const testLabel = "2999910002403";
const product = { code: "TEST-BALANZA", scale_plu: "99991", unit_type: "kg", price_cents: 80000 };

test("una etiqueta con importe identifica el PLU y valida el dígito de control", () => {
  assert.deepEqual(readScaleLabel(` ${testLabel}\r\n`), { plu: "99991", amountCents: 24000 });
  assert.throws(() => readScaleLabel("2999910002404"), /código de la etiqueta es inválido/);
  assert.throws(() => readScaleLabel("2999910000003"), /importe válidos/);
  assert.equal(readScaleLabel("TEST-PRODUCTO"), null);
  assert.equal(readScaleLabel("299991000240"), null);
});

test("Caja conserva la prioridad del código de barras exacto y limita la asociación a productos de prueba por kilo", () => {
  const ordinaryProduct = { barcode: testLabel };
  assert.equal(exactScanProduct([product, ordinaryProduct], testLabel), ordinaryProduct);
  assert.equal(scaleProduct([product], "99991"), product);
  assert.throws(() => scaleProduct([product], "99992"), /No hay un producto por kilo/);
  assert.throws(() => scaleProduct([{ ...product, unit_type: "unit" }], "99991"), /No hay un producto por kilo/);
});

test("Caja usa el peso impreso y agrega el producto solo si el importe coincide", () => {
  assert.equal(scaleTicketQuantity(product, "0,300", 24000), "0,300");
  assert.throws(() => scaleTicketQuantity(product, "", 24000), /Ingresá una cantidad/);
  assert.throws(() => scaleTicketQuantity(product, "0,310", 24000), /importe de la etiqueta no coincide/);
  assert.throws(() => scaleTicketQuantity({ ...product, price_cents: 81000 }, "0,300", 24000), /precio vigente/);
  const quantity = scaleTicketQuantity(product, "0,300", 24000, "0,300");
  assert.equal(ticketItem(product, quantity).milli, 600);
  assert.equal(ticketItem(product, quantity).subtotal, 48000);
});

test("Caja calcula el peso al gramo cuando reproduce el importe de la etiqueta", () => {
  const quantity = inferScaleQuantity(product, readScaleLabel(testLabel).amountCents);
  assert.equal(quantity, "0,300");
  assert.equal(ticketItem(product, quantity).subtotal, 24000);
  assert.equal(inferScaleQuantity({ ...product, price_cents: 7500 }, 113), "0,015");
});

test("Caja solicita el peso si el importe no determina una cantidad positiva única", () => {
  assert.equal(inferScaleQuantity({ ...product, price_cents: 100 }, 24000), null);
  assert.equal(inferScaleQuantity({ ...product, price_cents: 250 }, 100), null);
  assert.equal(inferScaleQuantity({ ...product, price_cents: 0 }, 24000), null);
  assert.equal(inferScaleQuantity({ ...product, price_cents: 1 }, Number.MAX_SAFE_INTEGER), null);
});

test("Caja rechaza acumular etiquetas si el redondeo cambia el total", () => {
  assert.throws(() => scaleTicketQuantity(
    { ...product, price_cents: 19999 }, "0,500", 10000, "0,500",
  ), /no coincide al sumar ambos pesos/);
});

test("Caja acepta la etiqueta redondeada a pesos enteros y cobra peso por precio", () => {
  // $8.300/kg x 0,253 kg = $2.099,90; the scale prints $2.100.
  const priced = { ...product, price_cents: 830000 };
  assert.equal(inferScaleQuantity(priced, 210000), "0,253");
  assert.equal(scaleTicketQuantity(priced, "0,253", 210000), "0,253");
  assert.equal(ticketItem(priced, "0,253").subtotal, 209990);
  // $800/kg x 0,301 kg = $240,80, printed as $241.
  assert.equal(inferScaleQuantity(product, 24100), "0,301");
  // Half a peso or more away from the label is rejected.
  assert.throws(() => scaleTicketQuantity(priced, "0,254", 210000), /importe de la etiqueta no coincide/);
  assert.throws(() => scaleTicketQuantity(priced, "0,252", 210000), /importe de la etiqueta no coincide/);
});
