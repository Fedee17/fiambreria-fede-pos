import assert from "node:assert/strict";
import test from "node:test";
import {
  checkoutRequest, exactScanProduct, formatMoney, matchProducts, heavyWeight, missingWeight, nextWeighingText, parseVariableAmount, scaleTicketQuantity, scanProduct, stepTicketQuantity, ticketItem, ticketSubtotal,
} from "../src/web/checkoutModel.js";
import { buildCombinedPaymentPlan, buildSinglePaymentPlan } from "../src/data/paymentLogic.js";
import { catalogDraft, catalogPayload, productCategoryOptions } from "../src/web/catalogModel.js";
import { createDraft, finishSale, restoreSaleNumbers, resumeSale, saleNumber, startNextSale, switchSaleOwner } from "../src/web/openSales.js";

const unit = { id: "TEST-UNIT", code: "TEST-UNIT", barcode: "TEST-BAR-01", name: "TEST-Jamón", unit_type: "unit", price_cents: 4000005, stock_milli: 1000 };
const weight = { id: "TEST-KG", code: "TEST-KG", barcode: null, name: "TEST-Salame", unit_type: "kg", price_cents: 19, stock_milli: null };

test("importe variable se ingresa una sola vez y se conserva en centavos sin cantidad editable", () => {
  const product = { ...unit, unit_type: "variable", price_cents: 0, stock_milli: null };
  const draft = { ...catalogDraft("products", unit), unit_type: "variable", price_cents: "", scale_plu: "33" };
  const payload = catalogPayload("products", draft);
  assert.equal(payload.controls_stock, false);
  assert.equal(payload.price_cents, null);
  assert.equal(payload.scale_plu, null);
  assert.equal(parseVariableAmount("3500,05"), 350005);
  assert.equal(parseVariableAmount("12.5"), 1250);
  for (const value of ["", "0", "-1", "1,001", "1e3", "90071992547410"]) {
    assert.throws(() => parseVariableAmount(value), /importe/);
  }
  assert.throws(() => ticketItem(product, "1"), /ingresá el importe/);
  assert.throws(() => ticketItem(unit, "1", 4000005), /tipo de producto/);
  const line = ticketItem(product, undefined, 350005);
  assert.deepEqual(line, { product, milli: 1000, subtotal: 350005, insufficient: false });
  const plan = buildSinglePaymentPlan({ subtotalCents: 350005, method: "cash" });
  assert.deepEqual(checkoutRequest("TEST-REQUEST", [line], plan, false).p_items, [
    { product_id: product.id, quantity_milli: 1000, variable_amount_cents: 350005, stock_ack_milli: null },
  ]);
});

test("la ficha ofrece rubros del catálogo y conserva los ceros del código interno", () => {
  const record = { ...unit, code: "0007", category: "TEST-Rubro guardado" };
  const draft = catalogDraft("products", record);
  const options = productCategoryOptions([record, record, { category: "Almacén" }]);
  assert.equal(catalogDraft("products").category, "Sin clasificar");
  assert.equal(options[0], "Sin clasificar");
  assert.equal(options.filter((option) => option === "Almacén").length, 1);
  assert.equal(options.filter((option) => option === draft.category).length, 1);
  assert.equal(catalogPayload("products", { ...draft, code: " 0007 " }).code, "0007");
  assert.equal(scanProduct([record], "0007"), record);
  assert.throws(() => catalogPayload("products", { ...draft, code: " " }), /código interno/);
  assert.equal(catalogPayload("products", { ...draft, unit_type: "kg", scale_plu: "17" }).scale_plu, "00017");
  assert.equal(catalogPayload("products", { ...draft, scale_plu: "17" }).scale_plu, null);
  assert.throws(() => catalogPayload("products", { ...draft, unit_type: "kg", scale_plu: "0" }), /PLU de balanza/);
});

test("el formato monetario conserva centavos de acumulados mayores que el máximo entero seguro", () => {
  assert.equal(formatMoney("900719925474099199").replace(/\s/g, " "), "$ 9.007.199.254.740.991,99");
  assert.equal(formatMoney(2201).replace(/\s/g, " "), "$ 22,01");
});

test("Caja encuentra nombres sin diferencias de acento y prioriza código exacto al escanear", () => {
  assert.deepEqual(matchProducts([unit, weight], "jamon"), [unit]);
  assert.equal(scanProduct(matchProducts([unit, weight], "test-bar-01"), "test-bar-01"), unit);
  assert.equal(scanProduct([unit, weight], "test"), unit);
  assert.equal(scanProduct([unit, weight], "test", 1), weight);
  assert.equal(scanProduct([unit, weight], "test-bar-01", 1), unit);
  assert.equal(scanProduct([unit], " "), null);
  const hidden = { ...unit, code: "3f2a9c1e-0b7d-4e8a-9a51-12de00a7c4b2", barcode: null, name: "TEST-Queso" };
  assert.deepEqual(matchProducts([hidden], "a"), []);
  assert.deepEqual(matchProducts([hidden], hidden.code), [hidden]);
});

test("Caja encuentra un artículo de importe variable por nombre parcial y el lector requiere su código", () => {
  const variable = { ...unit, code: "TEST-CP42-VARIOS", barcode: null, name: "TEST-CP42 Varios", unit_type: "variable" };
  const products = [unit, weight, variable];
  assert.deepEqual(matchProducts(products, "varios"), [variable]);
  assert.equal(scanProduct(matchProducts(products, "VÁRIOS"), "VÁRIOS"), variable);
  assert.equal(exactScanProduct(products, "varios"), undefined);
  assert.equal(exactScanProduct(products, variable.code), variable);
});

test("Caja calcula unidad y peso con half-up y detecta stock insuficiente", () => {
  const one = ticketItem(unit, "1");
  const half = ticketItem(weight, "0,500");
  assert.equal(half.milli, 500);
  assert.equal(half.subtotal, 10);
  assert.equal(ticketSubtotal([one, half]), 4000015);
  assert.equal(ticketItem(unit, "2").insufficient, true);
  assert.equal(half.insufficient, false);
  assert.throws(() => ticketItem(unit, "0,500"), /entera/);
  assert.throws(() => ticketItem(weight, "0,0001"), /tres decimales/);
});

test("la segunda pesada a mano del mismo fiambre se suma a la primera", () => {
  assert.equal(nextWeighingText(weight, "0,3"), "0,300+");
  assert.equal(nextWeighingText(weight, "0,300+0,250"), "0,550+");
  assert.equal(nextWeighingText(weight, ""), "");
  assert.equal(nextWeighingText(weight, "0,300+"), "0,300+");
  assert.equal(missingWeight("0,300+"), true);
  assert.equal(missingWeight("0,300+0,250"), false);
  assert.equal(ticketItem(weight, "0,300+0,250").milli, 550);
  assert.equal(ticketItem(weight, "0,300+0,250").subtotal, ticketItem(weight, "0,550").subtotal);
  assert.throws(() => ticketItem(weight, "0,300+"), /cantidad/);
  assert.throws(() => ticketItem(weight, "0,300+0"), /mayor que cero/);
  assert.throws(() => ticketItem(unit, "1+1"), /cantidad/);
  const dear = { ...weight, price_cents: 1000000 };
  assert.equal(scaleTicketQuantity(dear, "0,100", 100000, "0,300+0,250"), "0,650");
});

test("un peso cargado en gramos se avisa y ofrece el valor en kilos", () => {
  assert.deepEqual(heavyWeight("300"), { suggestion: "0,300" });
  assert.deepEqual(heavyWeight("1200"), { suggestion: "1,200" });
  assert.deepEqual(heavyWeight("0,300+250"), { suggestion: "0,300+0,250" });
  assert.deepEqual(heavyWeight("25"), { suggestion: null });
  assert.equal(heavyWeight("8,500"), null);
  assert.equal(heavyWeight("0,300"), null);
});

test("una cantidad o un total fuera de rango se explica en español", () => {
  assert.throws(() => ticketItem(unit, "7790000000011"), /^Error: La cantidad es demasiado grande\.$/);
  assert.throws(() => ticketItem(weight, "99999999999999999"), /^Error: La cantidad es demasiado grande\.$/);
  const huge = { subtotal: Number.MAX_SAFE_INTEGER };
  assert.throws(() => ticketSubtotal([huge, huge]), /^Error: El total es demasiado grande\.$/);
});

test("el payload combinado lleva partes base y stock confirmado, con vuelto solo en efectivo simple", () => {
  const lines = [ticketItem(unit, "2"), ticketItem(weight, "0,500")];
  const subtotal = ticketSubtotal(lines);
  const plan = buildCombinedPaymentPlan({ subtotalCents: subtotal, firstMethod: "cash", secondMethod: "credit", firstAmountCents: 4000005 });
  const request = checkoutRequest("TEST-REQUEST", lines, plan, true, " TEST-Pedido 42 ", 2);
  assert.equal(request.p_reference, "TEST-Pedido 42");
  assert.equal(request.p_owner_slot, 2);
  assert.equal(request.p_first_base_cents, 4000005);
  assert.equal(request.p_second_method, "credit");
  assert.equal(request.p_cash_received_cents, null);
  assert.deepEqual(request.p_items.map((item) => item.stock_ack_milli), [1000, null]);
  assert.ok(plan.payments.every((part) => part.changeCents === undefined));
  const simple = buildSinglePaymentPlan({ subtotalCents: 4000015, method: "cash", cashReceivedCents: 5000000 });
  assert.equal(simple.payments[0].changeCents, 1399987);
  assert.equal(checkoutRequest("TEST-REQUEST", lines, simple, false).p_cash_received_cents, 5000000);
});

test("Caja ajusta cantidades de mostrador en una unidad o 50 gramos", () => {
  assert.equal(stepTicketQuantity(999000, "unit", 1), "1000");
  assert.equal(stepTicketQuantity(250, "kg", 1), "0,3");
  assert.equal(stepTicketQuantity(250, "kg", -1), "0,2");
  assert.equal(stepTicketQuantity(50, "kg", -1), null);
});

test("ventas abiertas conservan referencia y productos al alternar y cierran solo el ticket cobrado", () => {
  const first = { ...createDraft("TEST-1"), reference: "TEST-Pedido 1", rows: [unit] };
  const second = { ...createDraft("TEST-2", 2), reference: "TEST-Pedido 2" };
  const blank = createDraft("TEST-3", 3);
  const parked = startNextSale({ active: first, parked: [], nextNumber: 2 }, second);
  const resumed = resumeSale(parked, first.id);
  assert.deepEqual(resumed, { active: first, parked: [second], nextNumber: 3 });
  assert.deepEqual(finishSale(resumed, first.id, blank), { active: blank, parked: [second], nextNumber: 4 });
  assert.deepEqual(finishSale(resumed, second.id, blank), { active: first, parked: [], nextNumber: 3 });
});

test("una venta vacía no queda entre las ventas abiertas", () => {
  const sold = { ...createDraft("TEST-1"), rows: [unit] };
  const blank = createDraft("TEST-2", 2);
  const state = { active: blank, parked: [sold], nextNumber: 3 };
  assert.equal(startNextSale(state, createDraft("TEST-3", 3)), state);
  assert.deepEqual(resumeSale(state, sold.id), { active: sold, parked: [], nextNumber: 3 });
  assert.deepEqual(switchSaleOwner(state, 2), { ...state, active: { ...blank, ownerSlot: 2 } });
  assert.deepEqual(restoreSaleNumbers({ active: sold, parked: [blank], nextNumber: 3 }), { active: sold, parked: [], nextNumber: 3 });
});

test("Caja recupera borradores anteriores y conserva sus números al volver a abrir la pestaña", () => {
  const old = { id: "TEST-OLD", rows: [unit], reference: "TEST-Pedido" };
  const recent = { id: "TEST-ACTIVE", rows: [], reference: "" };
  const restored = restoreSaleNumbers({ active: recent, parked: [old] });
  assert.equal(saleNumber(restored.parked[0]), "#0001");
  assert.equal(saleNumber(restored.active), "#0002");
  assert.equal(restored.parked[0].ownerSlot, 1);
  assert.equal(restored.nextNumber, 3);
  assert.deepEqual(restoreSaleNumbers(restored), restored);
});

test("Cambiar de dueño en Caja recupera su venta más reciente y mantiene los demás tickets", () => {
  const first = { ...createDraft("TEST-1", 1, 1), reference: "TEST-Pedido A", rows: [unit] };
  const older = createDraft("TEST-2", 2, 2);
  const latest = { ...createDraft("TEST-3", 3, 2), reference: "TEST-Pedido B" };
  const state = { active: first, parked: [older, latest], nextNumber: 4 };
  const moved = switchSaleOwner(state, 2);
  assert.equal(moved.active, latest);
  assert.deepEqual(moved.parked, [first, older]);
  const added = switchSaleOwner(moved, 3, (_id, number, slot) => createDraft("TEST-4", number, slot));
  assert.equal(added.active.ownerSlot, 3);
  assert.equal(saleNumber(added.active), "#0004");
  const restored = restoreSaleNumbers(added);
  assert.deepEqual(switchSaleOwner(restored, 1).active, first);
  assert.equal(switchSaleOwner(restored, 3), restored);
});
