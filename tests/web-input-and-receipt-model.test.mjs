import assert from "node:assert/strict";
import test from "node:test";
import { catalogDraft, catalogPayload, roundUpToHundredPesos } from "../src/web/catalogModel.js";
import { parseCostMicros, parseMoneyCents, parseQuantityMilli } from "../src/web/numberInput.js";
import { buildReceiptRequest, calculateReceiptLine, parseReceiptDraft, receiptDraftText, receiptLineDraft } from "../src/web/receiptModel.js";
import { serverRejected } from "../src/web/usePendingOperation.js";

test("los importes respetan el punto de miles y la coma decimal sin redondear en silencio", () => {
  assert.equal(parseMoneyCents("12.345"), 1234500);
  assert.equal(parseMoneyCents("12.345,67"), 1234567);
  assert.equal(parseMoneyCents("$ 1.234.567,8"), 123456780);
  assert.equal(parseMoneyCents("1234.5"), 123450);
  assert.equal(parseMoneyCents("950"), 95000);
  assert.equal(parseMoneyCents(""), null);
  assert.throws(() => parseMoneyCents("12,345"), /hasta 2 decimales/);
  assert.throws(() => parseMoneyCents("1.23.4"), /Revisá/);
  assert.throws(() => parseMoneyCents("-5"), /Revisá/);
});

test("las cantidades y los costos rechazan un punto ambiguo y decimales de más", () => {
  assert.equal(parseQuantityMilli("1,5"), 1500);
  assert.equal(parseQuantityMilli("1000"), 1000000);
  assert.equal(parseQuantityMilli("1.5"), 1500);
  assert.throws(() => parseQuantityMilli("1.000"), /decimales con coma/);
  assert.throws(() => parseQuantityMilli("0,0005"), /hasta 3 decimales/);
  assert.throws(() => parseCostMicros("1.234"), /decimales con coma/);
  assert.equal(parseCostMicros("1.234,5"), 1234500000);
});

test("Productos guarda el mismo precio redondeado a la centena que muestra", () => {
  assert.equal(roundUpToHundredPesos(123456), 130000);
  assert.equal(roundUpToHundredPesos(130000), 130000);
  assert.equal(roundUpToHundredPesos(0), 0);
  const draft = { ...catalogDraft("products", {}), name: "TEST-Precio", code: "TEST-PRECIO", price_cents: "12.345" };
  assert.equal(catalogPayload("products", draft).price_cents, 1234500);
});

const cheese = { id: "p1", name: "TEST-Queso", unit_type: "unit", stock_milli: 2000, price_cents: 10000,
  last_purchase_cost_micros: 80000000, gain_basis_points: 5000 };
const ham = { id: "p2", name: "TEST-Jamón", unit_type: "kg", stock_milli: null, price_cents: 0,
  last_purchase_cost_micros: null, gain_basis_points: null };

test("Recepción calcula subtotal y precio igual que la base", () => {
  const line = { ...receiptLineDraft(cheese), quantity: "10", cost: "100", discount: "50" };
  assert.equal(line.gain, "50");
  const calculated = calculateReceiptLine(line);
  assert.equal(calculated.subtotalCents, 95000);
  assert.equal(calculated.priceCents, 20000);
  assert.deepEqual(calculated.request, {
    product_id: "p1", quantity_milli: 10000, invoice_cost_micros: 100000000, discount_cents: 5000, gain_basis_points: 5000,
  });
  assert.throws(() => calculateReceiptLine({ ...line, quantity: "1.000" }), /decimales con coma/);
  assert.throws(() => calculateReceiptLine({ ...line, cost: "" }), /costo por unidad/);
  assert.throws(() => calculateReceiptLine({ ...line, discount: "2.000" }), /supera su importe/);
  assert.throws(() => calculateReceiptLine({ ...receiptLineDraft(ham), quantity: "1,5", cost: "6000" }), /ganancia/);
});

test("Recepción arma la solicitud y controla el total declarado", () => {
  const lines = [{ ...receiptLineDraft(cheese), quantity: "10", cost: "100", discount: "50" }];
  const base = { id: "r1", supplier: " Sur ", date: "2026-12-01", documentType: "delivery_note", documentNumber: " 0005-00002528 ",
    total: "950", otherSupplierConfirmed: false, lines };
  const { request, itemsTotal } = buildReceiptRequest(base);
  assert.equal(itemsTotal, 95000);
  assert.equal(request.p_form.declared_total_cents, 95000);
  assert.equal(request.p_form.supplier, "Sur");
  assert.equal(request.p_form.document_type, "delivery_note");
  assert.throws(() => buildReceiptRequest({ ...base, documentType: "" }), /factura o remito/);
  assert.throws(() => buildReceiptRequest({ ...base, total: "12.345" }), /no coincide/);
  assert.deepEqual(request.p_form.documents, ["0005-00002528"]);
  assert.throws(() => buildReceiptRequest({ ...base, documentNumber: "5-1" }), /formato/);
  assert.throws(() => buildReceiptRequest({ ...base, documentNumber: "0005-00002528\n0005-00002529" }), /formato/);
  // Without a configured stock, the received quantity becomes the initial one.
  const hamLine = { ...receiptLineDraft(ham), quantity: "1", cost: "1", gain: "1" };
  const counted = buildReceiptRequest({ ...base, total: "", lines: [...lines, hamLine] }).request;
  assert.equal(counted.p_form.items[1].initialize_stock, true);
  assert.equal(Object.hasOwn(counted.p_form.items[0], "initialize_stock"), false);
});

test("Recepción conserva lo cargado al recargar la página y descarta un borrador dañado", () => {
  const empty = { supplier: "", date: "2026-12-01", documentType: "invoice", documentNumber: "", total: "", lines: [], createdIds: [] };
  assert.equal(receiptDraftText(empty), null);
  const draft = { ...empty, supplier: "TEST-Sur", lines: [{ ...receiptLineDraft({ ...cheese, id: "p1" }), quantity: "2" }] };
  assert.deepEqual(parseReceiptDraft(receiptDraftText(draft)), JSON.parse(JSON.stringify(draft)));
  for (const text of [null, "", "{", "{}", JSON.stringify({ ...draft, documentType: "x" }), JSON.stringify({ ...draft, lines: [{}] })]) {
    assert.equal(parseReceiptDraft(text), null);
  }
});

test("Caja libera una operación que la base rechazó y conserva la incierta", () => {
  assert.equal(serverRejected({ code: "42501" }), true);
  assert.equal(serverRejected({ code: "P0001" }), true);
  assert.equal(serverRejected({ code: "PGRST202" }), true);
  assert.equal(serverRejected({ code: "" }), false);
  assert.equal(serverRejected({ code: undefined }), false);
  assert.equal(serverRejected({ message: "TypeError: Failed to fetch" }), false);
  assert.equal(serverRejected({ code: "FISCAL_REJECTED" }), false);
});

test("Productos recalcula en vivo el precio y la ganancia en pesos desde el último costo y la ganancia", async () => {
  const { suggestedRealPrice, gainCents } = await import("../src/web/catalogModel.js");
  // $940,33 × 1,5 = $1.410,495 → $1.410,50 → redondeado hacia arriba a $1.500.
  assert.equal(suggestedRealPrice("940,33", "50"), 150000);
  assert.equal(suggestedRealPrice("1000", "0"), 100000);
  assert.equal(suggestedRealPrice("1000", "0,01"), 110000);
  assert.equal(suggestedRealPrice("", "50"), null);
  assert.equal(suggestedRealPrice("940,33", ""), null);
  assert.equal(suggestedRealPrice("0", "50"), null);
  assert.equal(suggestedRealPrice("940,33", "abc"), null);
  assert.equal(gainCents(150000n, "940,33"), 55967n);
  assert.equal(gainCents(150000n, "940,335"), 55966n);
  assert.equal(gainCents(150000n, ""), null);
  assert.equal(gainCents(null, "940,33"), null);
});

test("Al borrar o dejar a medias la ganancia o el costo, el precio vuelve al último que se escribió", async () => {
  const { changeProductDraft } = await import("../src/web/catalogModel.js");
  const start = { last_purchase_cost_micros: "940,33", gain_basis_points: "50", price_cents: "1500" };
  let draft = changeProductDraft(start, "gain_basis_points", "60", "1500");
  assert.equal(draft.price_cents, "1600");
  draft = changeProductDraft(draft, "gain_basis_points", "", "1500");
  assert.equal(draft.price_cents, "1500");
  draft = changeProductDraft(draft, "last_purchase_cost_micros", "9", "1500");
  assert.equal(draft.price_cents, "1500");
  draft = changeProductDraft(draft, "gain_basis_points", "5", "1500");
  assert.equal(draft.price_cents, "100");
  draft = changeProductDraft(draft, "price_cents", "2500", "2500");
  assert.equal(draft.price_cents, "2500");
  assert.equal(changeProductDraft(draft, "name", "TEST-Otro", "2500").price_cents, "2500");
});

test("La ficha muestra fecha y cantidad de cada recepción en formato argentino", async () => {
  const { receiptDateText, receiptQuantityText } = await import("../src/web/catalogModel.js");
  assert.equal(receiptDateText("2026-12-05"), "05/12/2026");
  assert.equal(receiptQuantityText(10000, "unit"), "10 u.");
  assert.equal(receiptQuantityText(1500, "kg"), "1,5 kg");
  assert.equal(receiptQuantityText(250, "kg"), "0,25 kg");
});
