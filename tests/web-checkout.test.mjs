import assert from "node:assert/strict";
import test from "node:test";
import {
  checkoutRequest, exactScanProduct, formatMoney, matchProducts, parseVariableAmount, scanProduct, stepTicketQuantity, ticketItem, ticketSubtotal,
} from "../src/web/checkoutModel.js";
import { buildCombinedPaymentPlan, buildSinglePaymentPlan } from "../src/data/paymentLogic.js";
import { catalogDraft, catalogPayload, productCategoryOptions } from "../src/web/catalogModel.js";
import { calculatePurchaseLine, purchaseRequest } from "../src/web/purchaseModel.js";
import { createDraft, finishSale, restoreSaleNumbers, resumeSale, saleNumber, startNextSale, switchSaleOwner } from "../src/web/openSales.js";
import { getTestCatalog } from "../src/web/supabase.js";

const unit = { id: "TEST-UNIT", code: "TEST-UNIT", barcode: "TEST-BAR-01", name: "TEST-Jamón", unit_type: "unit", price_cents: 4000005, stock_milli: 1000 };
const weight = { id: "TEST-KG", code: "TEST-KG", barcode: null, name: "TEST-Salame", unit_type: "kg", price_cents: 19, stock_milli: null };

test("gestión de prueba separa los productos del catálogo que devuelve el piloto publicado", async () => {
  const testProduct = { ...unit, code: "0007", is_test: true };
  const realProduct = { ...weight, active: true, is_test: false };
  const suppliers = [{ id: "TEST-SUPPLIER" }];
  const signal = new AbortController().signal;
  const client = {
    rpc(name) {
      assert.equal(name, "pos_test_catalog");
      return {
        async abortSignal(actual) {
          assert.equal(actual, signal);
          return { data: { products: [testProduct, realProduct], suppliers } };
        },
      };
    },
  };
  assert.deepEqual(await getTestCatalog(client, signal), { products: [testProduct], suppliers });
});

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
  assert.deepEqual(startNextSale({ active: blank, parked: [], nextNumber: 4 }, second).parked, [blank]);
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

test("Compras calcula precio desde el último costo efectivo y valida el total declarado", () => {
  const line = calculatePurchaseLine(
    { productId: unit.id, quantity: "2", cost: "700", discount: "100", gain: "25" }, { ...unit, active: true },
  );
  assert.equal(line.subtotal, 130000);
  assert.equal(line.lastCost, 650000000);
  assert.equal(line.price, 81250);
  const draft = {
    supplierId: "TEST-SUPPLIER", documentTypeCode: "delivery_note", externalReference: " test-remito ",
    date: "2026-11-27", note: "", declaredTotal: "1300",
  };
  const request = purchaseRequest("TEST-REQUEST", draft, [{ calculated: line }]);
  assert.equal(request.p_document.reference, "TEST-REMITO");
  assert.equal(request.p_declared_cents, 130000);
  assert.deepEqual(request.p_items[0], {
    product_id: unit.id, quantity_milli: 2000, invoice_cost_micros: 700000000, discount_cents: 10000, gain_basis_points: 2500,
  });
  assert.throws(() => purchaseRequest("TEST-REQUEST", { ...draft, declaredTotal: "1301" }, [{ calculated: line }]), /no coincide/);
});
