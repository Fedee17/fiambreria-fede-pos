import assert from "node:assert/strict";
import test from "node:test";
import { checkoutRequest, formatMoney, formatQuantity, ticketItem } from "../src/web/checkoutModel.js";
import { buildSinglePaymentPlan } from "../src/data/paymentLogic.js";
import {
  attachPromotions, businessDay, promotedItem, promotionDraft, promotionPayload, promotionStatus, promotionSummary, shelfOffers,
} from "../src/web/promotionModel.js";

const monday = new Date("2026-12-21T15:00:00Z");
const cheese = { id: "TEST-C", name: "TEST-Queso", unit_type: "unit", price_cents: 10000, stock_milli: null };
const ham = { id: "TEST-J", name: "TEST-Jamón", unit_type: "kg", price_cents: 1330000, stock_milli: null };
const bread = { id: "TEST-P", name: "TEST-Pan", unit_type: "unit", price_cents: 250000, stock_milli: null };
const tenOff = { id: "p1", name: "TEST-10 %", kind: "percent", percent_bp: 1000 };
const twentyOff = { id: "p2", name: "TEST-20 %", kind: "percent", percent_bp: 2000 };
const threeForTwo = { id: "p3", name: "TEST-3x2", kind: "bundle", group_size: 3, percent_bp: 10000 };
const bulk = { id: "p4", name: "TEST-Cantidad", kind: "quantity_price", min_quantity_milli: 500, special_price_cents: 1200000 };
const line = (product, quantity, promotions) => promotedItem(ticketItem({ ...product, promotions }, quantity), monday);

test("the shop's day is counted in Buenos Aires", () => {
  assert.deepEqual(businessDay(new Date("2026-12-22T02:30:00Z")), { day: "2026-12-21", weekday: 1 });
  assert.deepEqual(businessDay(new Date("2026-12-22T03:30:00Z")), { day: "2026-12-22", weekday: 2 });
});

test("each line takes the promotion that saves the most, with the same figures as the database", () => {
  assert.deepEqual([line(cheese, "3", [tenOff]).discount, line(cheese, "3", [tenOff]).subtotal], [3000, 27000]);
  const breads = line(bread, "7", [threeForTwo]);
  assert.deepEqual([breads.gross, breads.discount, breads.subtotal, breads.promotion.id], [1750000, 500000, 1250000, "p3"]);
  assert.equal(line(bread, "2", [threeForTwo]).discount, 0);
  assert.equal(line(ham, "0,750", [bulk]).discount, 97500);
  assert.equal(line(ham, "0,499", [bulk]).discount, 0);
  const light = line(ham, "0,499", [bulk, twentyOff]);
  assert.deepEqual([light.gross, light.discount, light.promotion.id], [663670, 132734, "p2"]);
  assert.equal(line(ham, "0,500", [bulk, twentyOff]).discount, 133000);
  // A line always keeps one cent, and an item with no promotion stays as it was.
  assert.equal(line({ ...bread, price_cents: 1 }, "1", [{ ...threeForTwo, group_size: 2 }, tenOff]).discount, 0);
  assert.deepEqual([line({ ...bread, price_cents: 2 }, "1", [{ ...tenOff, percent_bp: 9999 }]).subtotal], [1]);
  const plain = { ...cheese, promotions: [] };
  assert.deepEqual(promotedItem(ticketItem(plain, "2"), monday), { ...ticketItem(plain, "2"), gross: 20000, discount: 0, promotion: null });
});

test("the Caja shelf shows today's offers first, then the rest by name, without variable amounts", () => {
  const anchovy = { id: "TEST-A", name: "TEST-Anchoas", unit_type: "unit", price_cents: 90000, promotions: [{ ...tenOff, ends_on: "2026-12-20" }] };
  const products = [{ ...ham, promotions: [{ ...tenOff, weekdays: [2] }, bulk] }, { ...cheese, promotions: [tenOff] },
    { ...bread }, anchovy, { id: "TEST-V", name: "TEST-Varios", unit_type: "variable", promotions: [tenOff] }];
  assert.deepEqual(shelfOffers(products, monday).map(({ product, promotion }) => [product.id, promotion?.id ?? null]),
    [["TEST-J", "p4"], ["TEST-C", "p1"], ["TEST-A", null], ["TEST-P", null]]);
  assert.deepEqual(shelfOffers(products, monday, 3).map(({ product }) => product.id), ["TEST-J", "TEST-C", "TEST-A"]);
  assert.equal(shelfOffers(products, monday, 1).length, 1);
  assert.equal(shelfOffers([], monday).length, 0);
});

test("dates and weekdays decide whether a promotion applies", () => {
  assert.equal(line(cheese, "1", [{ ...tenOff, weekdays: [2, 3] }]).discount, 0);
  assert.equal(line(cheese, "1", [{ ...tenOff, weekdays: [1] }]).discount, 1000);
  assert.equal(line(cheese, "1", [{ ...tenOff, starts_on: "2026-12-22" }]).discount, 0);
  assert.equal(line(cheese, "1", [{ ...tenOff, ends_on: "2026-12-20" }]).discount, 0);
  assert.equal(line(cheese, "1", [{ ...tenOff, starts_on: "2026-12-21", ends_on: "2026-12-21" }]).discount, 1000);
  assert.equal(promotionStatus({ active: true, starts_on: "2026-12-25" }, monday), "Programada");
  assert.equal(promotionStatus({ active: true, ends_on: "2026-12-20" }, monday), "Vencida");
  assert.equal(promotionStatus({ active: false }, monday), "Pausada");
});

test("a sale with no promotion is sent exactly as before; a promoted line adds its discount", () => {
  const plan = (subtotal) => buildSinglePaymentPlan({ subtotalCents: subtotal, method: "cash", cashReceivedCents: subtotal });
  const plain = checkoutRequest("r", [line(cheese, "2", [])], plan(20000), false, "", 1);
  assert.deepEqual(plain.p_items, [{ product_id: "TEST-C", quantity_milli: 2000, price_cents: 10000, stock_ack_milli: null }]);
  const promoted = checkoutRequest("r", [line(cheese, "2", [tenOff])], plan(18000), false, "", 1);
  assert.deepEqual(promoted.p_items, [{ product_id: "TEST-C", quantity_milli: 2000, price_cents: 10000, stock_ack_milli: null,
    discount_cents: 2000, promotion_id: "p1" }]);
});

test("the catalog carries the promotions of each product", () => {
  const products = attachPromotions([cheese, bread], [{ ...tenOff, product_ids: ["TEST-C"] }, { ...threeForTwo, product_ids: ["TEST-C", "TEST-P"] }]);
  assert.deepEqual(products[0].promotions.map((promotion) => promotion.id), ["p1", "p3"]);
  assert.equal(products[1].promotions.length, 1);
  assert.equal("product_ids" in products[1].promotions[0], false);
});

test("the Promociones form names a promotion by what it offers and checks its figures", () => {
  const helpers = { formatMoney, formatQuantity };
  const draft = { ...promotionDraft(null), categories: ["Quesos"] };
  assert.deepEqual(promotionPayload(draft, helpers), { kind: "percent", percent_bp: 1000, product_ids: [], categories: ["Quesos"],
    starts_on: null, ends_on: null, weekdays: null, active: true, name: "10 % de descuento · Quesos" });
  const bundle = promotionPayload({ ...draft, kind: "bundle", groupSize: "3", groupPercent: "100", products: [bread], weekdays: [6, 5] }, helpers);
  assert.deepEqual([bundle.name, bundle.group_size, bundle.percent_bp, bundle.weekdays], ["3x2 · Quesos, TEST-Pan", 3, 10000, [5, 6]]);
  assert.equal(promotionSummary({ kind: "bundle", group_size: 2, percent_bp: 5000 }, formatMoney, formatQuantity), "2ª al 50 %");
  const quantity = promotionPayload({ ...draft, name: " Mayorista ", kind: "quantity_price", minQuantity: "0,5", specialPrice: "12.000" }, helpers);
  assert.deepEqual([quantity.name, quantity.min_quantity_milli, quantity.special_price_cents, quantity.percent_bp], ["Mayorista", 500, 1200000, undefined]);
  assert.equal(promotionPayload({ ...draft, weekdays: [1, 2, 3, 4, 5, 6, 7] }, helpers).weekdays, null);
  assert.throws(() => promotionPayload({ ...draft, categories: [] }, helpers), /producto o un rubro/);
  assert.throws(() => promotionPayload({ ...draft, percent: "100" }, helpers), /porcentaje/);
  assert.throws(() => promotionPayload({ ...draft, kind: "bundle", groupSize: "1" }, helpers), /grupo/);
  assert.throws(() => promotionPayload({ ...draft, kind: "quantity_price", minQuantity: "", specialPrice: "1" }, helpers), /cantidad/);
  assert.throws(() => promotionPayload({ ...draft, startsOn: "2027-02-01", endsOn: "2027-01-01" }, helpers), /fin/);
  const saved = { ...quantity, id: "x", products: [], revision: 1, min_quantity_milli: 500, special_price_cents: 1200000 };
  assert.deepEqual([promotionDraft(saved).minQuantity, promotionDraft(saved).specialPrice], ["0,5", "12000"]);
});
