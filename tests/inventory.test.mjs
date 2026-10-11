import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { isDesktopRuntime } from "../src/data/masterDataSource.js";
import { exampleProductCount, inventorySeed } from "../src/data/inventorySeed.example.js";
import {
  calculateWeightedAverage,
  createProductFromDraft,
  createSupplierFromDraft,
  findProducts,
  findSuppliers,
  isValidCuit,
  nextInternalCode,
  normalizeText,
  normalizeCuit,
  parseQuantityValue,
  removePurchaseItem,
  supplierDisplayName,
  updatePurchaseItem,
  upsertPurchaseItem,
  upsertSupplier,
  validateSupplierDraft,
  validateProductDraft,
} from "../src/data/inventoryStore.js";
import {
  buildCombinedPaymentPlan,
  buildSinglePaymentPlan,
  moneyToCents,
  validatePaymentPlan,
} from "../src/data/paymentLogic.js";
import {
  buildSaleFinalizationARCA,
  buildSaleFinalizationN,
  FISCAL_FLOW_ARCA,
  FISCAL_FLOW_N,
  FISCAL_OPTION_ARCA_LABEL,
  FISCAL_OPTION_N_LABEL,
  FISCAL_STATUS_ARCA_INITIAL,
  FISCAL_STATUS_N_INITIAL,
  runSaleSQLiteTransaction,
} from "../src/data/saleFinalization.js";

const cents = (value) => moneyToCents(value);

async function loadCashierState({ desktop = true, temporary = false } = {}) {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  const context = vm.createContext({
    exampleInventorySeed: inventorySeed,
    window: desktop ? { desktopAPI: { repositories: { products: {} } } } : {},
    temporary,
    setSearch() {},
    setPendingProduct() {},
    setNotice() {},
  });
  const blankSale = source.slice(source.indexOf("function createBlankSale("), source.indexOf("function productDetail("));
  const total = source.slice(source.indexOf("const saleTotal ="), source.indexOf("const saleNumber ="));
  const updateItems = source.slice(source.indexOf("  const updateItems ="), source.indexOf("  const selectOwner ="));
  const addProduct = source.slice(source.indexOf("  const productToItem ="), source.indexOf("  const chooseProduct ="));
  // Run the actual initializer and add-product handlers without loading JSX or Electron userData.
  vm.runInContext(`
    const isDesktopRuntime = ${isDesktopRuntime.toString()};
    ${source.slice(source.indexOf("const owners ="), source.indexOf("const money ="))}
    ${blankSale}
    ${total}
    let sales = createInitialSales(temporary);
    const activeSaleId = createInitialActiveSaleId(temporary);
    const setSales = (updater) => { sales = updater(sales); };
    ${updateItems}
    ${addProduct}
    this.cashier = {
      sales: () => sales,
      activeSale: () => sales.find((sale) => sale.id === activeSaleId),
      subtotal: () => saleTotal(sales.find((sale) => sale.id === activeSaleId)),
      addProduct: addProductToSale,
    };
  `, context);
  assert.match(source, /useState\(\(\) => createInitialSales\(isTemporaryTestMode\)\)/);
  assert.match(source, /useState\(\(\) => createInitialActiveSaleId\(isTemporaryTestMode\)\)/);
  assert.match(source, /Total de la venta<\/span><strong>\{money\.format\(subtotal\)\}/);
  return context.cashier;
}

test("normal Electron starts with one empty selected ticket and zero quantity, subtotal and total", async () => {
  const cashier = await loadCashierState();
  assert.equal(cashier.sales().length, 1);
  assert.equal(cashier.activeSale().id, 1);
  assert.equal(cashier.activeSale().items.length, 0);
  assert.equal(cashier.activeSale().items.reduce((sum, item) => sum + item.qty, 0), 0);
  assert.equal(cashier.subtotal(), 0);
  assert.equal(cents(cashier.subtotal()), 0);
  assert.equal(cashier.sales().flatMap((sale) => sale.items).length, 0);
});

test("temporary Electron keeps its empty initial ticket and browser demo keeps its six example sales", async () => {
  const temporary = await loadCashierState({ temporary: true });
  assert.equal(temporary.sales().length, 1);
  assert.equal(temporary.activeSale().id, 1);
  assert.equal(temporary.activeSale().items.length, 0);
  const demo = await loadCashierState({ desktop: false });
  assert.equal(demo.sales().length, 6);
  assert.equal(demo.activeSale().id, 2);
  assert.equal(demo.activeSale().items.length, 3);
  assert.ok(demo.sales().every((sale) => sale.items.every((item) => item.code.startsWith("TEST-"))));
});

test("empty normal ticket accepts catalog products, merges units and leaves catalog and stock untouched", async () => {
  const cashier = await loadCashierState();
  const product = { ...inventorySeed[0], id: "test-added-product", internalCode: "TEST-ADDED-001", salePrice: 125.50, stock: 10 };
  const before = structuredClone(product);
  cashier.addProduct(product, 1, product.salePrice);
  assert.equal(cashier.activeSale().items.length, 1);
  assert.equal(cashier.activeSale().items[0].productId, product.id);
  assert.equal(cashier.activeSale().items[0].qty, 1);
  assert.equal(cents(cashier.subtotal()), 12550);
  cashier.addProduct(product, 1, product.salePrice);
  assert.equal(cashier.activeSale().items.length, 1);
  assert.equal(cashier.activeSale().items[0].qty, 2);
  assert.equal(cents(cashier.subtotal()), 25100);
  assert.deepEqual(product, before);
  assert.equal((await loadCashierState()).activeSale().items.length, 0);
});

test("uses only the three synthetic public inventory fixtures", () => {
  assert.equal(exampleProductCount, 3);
  assert.equal(inventorySeed.length, 3);
  assert.ok(inventorySeed.every((product) => product.internalCode.startsWith("TEST-")));
  assert.ok(inventorySeed.every((product) => product.name.startsWith("TEST-")));
  assert.deepEqual(inventorySeed.map((product) => product.unitType), ["unit", "kg", "variable"]);
});

test("includes one synthetic product without stock control", () => {
  const product = inventorySeed.find((item) => item.internalCode === "TEST-NOSTOCK-001");
  assert.equal(product.unitType, "variable");
  assert.equal(product.controlsStock, false);
  assert.equal(product.stock, null);
});

test("search ignores case and accents and quantity parsing respects unit type", () => {
  const products = inventorySeed.map((product) => ({
    ...product,
    searchText: normalizeText(`${product.internalCode} ${product.barcode} ${product.name}`),
  }));
  assert.ok(findProducts(products, "kilogramo").some((product) => product.internalCode === "TEST-KG-001"));
  assert.equal(parseQuantityValue("2", "unit"), 2);
  assert.equal(parseQuantityValue("2,5", "unit"), null);
  assert.equal(parseQuantityValue("0,250", "kg"), 0.25);
});

test("validates duplicate codes and creates new products after the synthetic inventory", () => {
  const code = nextInternalCode(inventorySeed);
  assert.equal(code, "1");
  const errors = validateProductDraft({ name: "TEST-Nuevo", internalCode: "TEST-UNIT-001", barcode: "", salePrice: 0 }, inventorySeed);
  assert.equal(errors.internalCode, "Ya existe un producto con ese código.");
  const repeatedNameErrors = validateProductDraft({ name: "TEST-Otro", internalCode: code, barcode: "", salePrice: 0 }, inventorySeed);
  assert.equal(repeatedNameErrors.name, undefined);
  const product = createProductFromDraft({ name: "  TEST-Nuevo producto  ", internalCode: code, unitType: "kg", salePrice: 300, controlsStock: true }, inventorySeed);
  assert.equal(product.internalCode, "1");
  assert.equal(product.name, "TEST-Nuevo producto");
  assert.equal(product.stock, 0);
  assert.equal(product.controlsStock, true);
});

test("calculates weighted average cost with zero, negative and positive stock", () => {
  assert.equal(calculateWeightedAverage(0, 200, 10, 500), 500);
  assert.equal(calculateWeightedAverage(-3, 200, 10, 450), 450);
  assert.equal(calculateWeightedAverage(10, 100, 5, 160), 120);
});

test("adds, edits and removes purchase draft items without touching product stock", () => {
  const product = { id: "p1", name: "Queso", unitType: "kg", stock: 4 };
  const first = upsertPurchaseItem([], product, { id: "line-1", qty: 1.5, cost: 1000, discount: 0, note: "" });
  assert.equal(first.length, 1);
  assert.equal(product.stock, 4);
  const merged = upsertPurchaseItem(first, product, { qty: 0.5, cost: 1200, discount: 50, note: "nuevo costo" });
  assert.equal(merged[0].qty, 2);
  assert.equal(merged[0].cost, 1200);
  assert.equal(merged[0].discount, 50);
  const edited = updatePurchaseItem(merged, "line-1", { qty: 3, cost: 900, discount: 25 });
  assert.equal(edited[0].qty * edited[0].cost - edited[0].discount, 2675);
  const removed = removePurchaseItem(edited, "line-1");
  assert.deepEqual(removed, []);
  assert.equal(product.stock, 4);
});

test("supplier validation normalizes CUIT, searches accents and allows repeated names with warning", () => {
  // CUIT sintético de prueba: no debe utilizarse como dato fiscal real ni predeterminado de producción.
  const supplier = createSupplierFromDraft({ name: "  TEST-Proveedor  ", cuit: "20-11111111-2", phone: "+54 9 11 0000", email: "test@example.invalid" });
  assert.equal(supplier.name, "TEST-Proveedor");
  assert.equal(supplier.cuit, "20111111112");
  assert.equal(isValidCuit(supplier.cuit), true);
  assert.equal(normalizeCuit("20-11111111-2"), "20111111112");
  assert.ok(findSuppliers([supplier], "test").length);
  assert.ok(findSuppliers([supplier], "11111111").length);
  const duplicateName = validateSupplierDraft({ name: "test-proveedor", cuit: "" }, [supplier]);
  assert.equal(duplicateName.errors.name, undefined);
  assert.ok(duplicateName.warnings.name);
  assert.equal(validateSupplierDraft({ name: "Otro", cuit: "20-00000000-0" }, [supplier]).errors.cuit, "El CUIT debe tener 11 dígitos y dígito verificador válido.");
  assert.equal(validateSupplierDraft({ name: "Otro", cuit: "20-11111111-2" }, [supplier]).errors.cuit, "Ya existe un proveedor con ese CUIT.");
  const edited = upsertSupplier([supplier], { ...supplier, phone: "011 5555" });
  assert.equal(edited[0].phone, "011 5555");
  assert.equal(supplierDisplayName({ supplier: "Histórico SA" }, [supplier]), "Histórico SA");
  assert.equal(supplierDisplayName({ supplierId: supplier.id, supplierNameSnapshot: "Nombre viejo" }, [{ ...supplier, name: "Nuevo" }]), "Nombre viejo");
});

test("purchase draft can keep supplier id and snapshot independently from current supplier name", () => {
  // CUIT sintético de prueba.
  const supplier = createSupplierFromDraft({ id: "sup-1", name: "TEST-Proveedor Norte", cuit: "20111111112" });
  const purchase = { id: "purchase-1", supplierId: supplier.id, supplier: supplier.name, supplierNameSnapshot: supplier.name, items: [] };
  assert.equal(supplierDisplayName(purchase, [{ ...supplier, name: "TEST-Proveedor Sur" }]), "TEST-Proveedor Norte");
});

test("product amount modal submits with Enter through a form", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(source, /function ProductAmountModal/);
  assert.match(source, /<form className="product-modal"[\s\S]*onSubmit=\{submit\}/);
  assert.match(source, /type="submit" disabled=\{!ready \|\| submitted\}/);
  assert.match(source, /if \(!ready \|\| submitted\) return;/);
});

test("single payment plans apply discounts and surcharges with cents", () => {
  const cash = buildSinglePaymentPlan({ subtotalCents: cents("40000"), method: "cash", cashReceivedCents: cents("40000") });
  assert.equal(cash.discountCents, cents("4000"));
  assert.equal(cash.totalCents, cents("36000"));
  assert.equal(cash.payments[0].adjustmentCents, -cents("4000"));

  assert.equal(buildSinglePaymentPlan({ subtotalCents: cents("39999.99"), method: "transfer" }).discountCents, 0);
  assert.equal(buildSinglePaymentPlan({ subtotalCents: cents("40000"), method: "transfer" }).totalCents, cents("36000"));
  assert.equal(buildSinglePaymentPlan({ subtotalCents: cents("20000"), method: "credit" }).totalCents, cents("22000"));
  assert.equal(buildSinglePaymentPlan({ subtotalCents: cents("12345.67"), method: "debit" }).totalCents, cents("12345.67"));
  assert.equal(buildSinglePaymentPlan({ subtotalCents: cents("12345.67"), method: "qr" }).totalCents, cents("12345.67"));
});

test("combined payment plans split exactly into two methods", () => {
  const cashCredit = buildCombinedPaymentPlan({ subtotalCents: cents("60000"), firstMethod: "cash", secondMethod: "credit", firstAmountCents: cents("40000"), cashReceivedCents: cents("50000") });
  assert.equal(cashCredit.discountCents, cents("4000"));
  assert.equal(cashCredit.surchargeCents, cents("2000"));
  assert.equal(cashCredit.totalCents, cents("58000"));
  assert.equal(cashCredit.payments.find((payment) => payment.method === "cash").payableAmountCents, cents("36000"));
  assert.equal(cashCredit.payments.find((payment) => payment.method === "cash").receivedAmountCents, undefined);
  assert.equal(cashCredit.payments.find((payment) => payment.method === "cash").changeCents, undefined);
  assert.equal(cashCredit.payments.find((payment) => payment.method === "credit").payableAmountCents, cents("22000"));

  assert.equal(buildCombinedPaymentPlan({ subtotalCents: cents("60000"), firstMethod: "transfer", secondMethod: "debit", firstAmountCents: cents("40000") }).totalCents, cents("56000"));
  assert.equal(buildCombinedPaymentPlan({ subtotalCents: cents("40000"), firstMethod: "cash", secondMethod: "transfer", firstAmountCents: cents("25000"), cashReceivedCents: cents("30000") }).totalCents, cents("36000"));
  assert.equal(buildCombinedPaymentPlan({ subtotalCents: cents("60000"), firstMethod: "cash", secondMethod: "credit", firstAmountCents: cents("20000"), cashReceivedCents: cents("20000") }).totalCents, cents("64000"));
  assert.equal(buildCombinedPaymentPlan({ subtotalCents: cents("60000"), firstMethod: "transfer", secondMethod: "credit", firstAmountCents: cents("30000") }).totalCents, cents("63000"));
});

test("confirmed combined payment rule does not require cash received or change", () => {
  const example = buildCombinedPaymentPlan({
    subtotalCents: cents("8730"),
    firstMethod: "cash",
    secondMethod: "credit",
    firstAmountCents: cents("4200"),
  });
  assert.equal(example.subtotalCents, cents("8730"));
  assert.equal(example.payments.find((payment) => payment.method === "cash").baseAmountCents, cents("4200"));
  assert.equal(example.payments.find((payment) => payment.method === "cash").payableAmountCents, cents("4200"));
  assert.equal(example.payments.find((payment) => payment.method === "cash").receivedAmountCents, undefined);
  assert.equal(example.payments.find((payment) => payment.method === "cash").changeCents, undefined);
  assert.equal(example.payments.find((payment) => payment.method === "credit").baseAmountCents, cents("4530"));
  assert.equal(example.payments.find((payment) => payment.method === "credit").adjustmentCents, cents("453"));
  assert.equal(example.payments.find((payment) => payment.method === "credit").payableAmountCents, cents("4983"));
  assert.equal(example.totalCents, cents("9183"));
  assert.doesNotThrow(() => validatePaymentPlan(example));
});

test("payment modal source hides cash received and change from combined payments", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  const combinedBlock = source.slice(source.indexOf('{mode === "combined"'), source.indexOf("function PaymentSummary"));
  assert.match(source, /const includesCash = mode === "single" && selectedMethod === "cash"/);
  assert.doesNotMatch(combinedBlock, /Dinero recibido/);
  assert.match(source, /cashPayment\?\.receivedAmountCents != null/);
  assert.match(source, /cashPayment\?\.changeCents != null/);
});

test("payment plans reject invalid distributions and inconsistent values", () => {
  assert.throws(() => buildCombinedPaymentPlan({ subtotalCents: cents("1000"), firstMethod: "cash", secondMethod: "cash", firstAmountCents: cents("500") }), /dos medios diferentes/);
  assert.throws(() => buildCombinedPaymentPlan({ subtotalCents: cents("1000"), firstMethod: "cash", secondMethod: "credit", firstAmountCents: cents("0") }), /mayor que cero/);
  assert.throws(() => buildCombinedPaymentPlan({ subtotalCents: cents("1000"), firstMethod: "cash", secondMethod: "credit", firstAmountCents: cents("-1") }), /mayor que cero/);
  assert.throws(() => buildCombinedPaymentPlan({ subtotalCents: cents("1000"), firstMethod: "cash", secondMethod: "credit", firstAmountCents: cents("1000") }), /menor que el subtotal/);
  assert.throws(() => buildSinglePaymentPlan({ subtotalCents: cents("40000"), method: "cash", cashReceivedCents: cents("35000") }), /no alcanza/);
  assert.throws(() => moneyToCents("NaN"), /inválido/);
  assert.throws(() => validatePaymentPlan({ subtotalCents: 100, totalCents: 100, payments: [{ method: "cash", baseAmountCents: 50, adjustmentCents: 0, payableAmountCents: 50 }, { method: "transfer", baseAmountCents: 50, adjustmentCents: 0, payableAmountCents: 50 }, { method: "qr", baseAmountCents: 0, adjustmentCents: 0, payableAmountCents: 0 }] }), /uno o dos/);
});

test("single cash payment still requires enough received money and calculates change", () => {
  const cash = buildSinglePaymentPlan({
    subtotalCents: cents("1000"),
    method: "cash",
    cashReceivedCents: cents("1200"),
  });
  assert.equal(cash.payments[0].receivedAmountCents, cents("1200"));
  assert.equal(cash.payments[0].changeCents, cents("200"));
  assert.throws(() => buildSinglePaymentPlan({
    subtotalCents: cents("1000"),
    method: "cash",
    cashReceivedCents: cents("999.99"),
  }), /no alcanza/);
});

test("purchases source separates success, detail, new draft and list actions", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(source, /const \[viewMode, setViewMode\]/);
  assert.match(source, /const \[lastConfirmedId, setLastConfirmedId\]/);
  assert.match(source, /const viewConfirmedPurchase = async \(\) => \{/);
  assert.match(source, /setViewMode\("detail"\)/);
  assert.match(source, /const backToPurchaseList = \(\) => \{/);
  assert.match(source, /setViewMode\("list"\)/);
  assert.match(source, /if \(!exists && !purchaseHasUnsavedChanges\(next\)\) return current;/);
  assert.match(source, /setViewMode\("success"\)/);
  assert.match(source, /onClick=\{viewConfirmedPurchase\}>Ver compra/);
  assert.match(source, /onClick=\{backToPurchaseList\}>Volver al listado/);
});

test("payment plan source preserves draft on fiscal back and prevents duplicate finalization", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(source, /buildCombinedPaymentPlan/);
  assert.match(source, /onComplete\(\{ \.\.\.plan, draftState:/);
  assert.match(source, /setPendingPayment\(\{ \.\.\.paymentResult, transactionBaseId:/);
  assert.match(source, /if \(!activeSale \|\| !pendingPayment \|\| fiscalProcessing\) return;/);
});

test("sale finalization supports both fiscal options and records stock movements", async () => {
  const sale = { id: 77, owner: "Fede", customer: "Mostrador", items: [{ productId: "p1", controlsStock: true, qty: 2 }] };
  const products = [{ id: "p1", name: "Leche", internalCode: "10", unitType: "unit", stock: 5, averageCost: 100 }];
  const createMovement = (product, type, quantity, note, extra) => ({ productId: product.id, type, quantity, note, ...extra });
  const arca = buildSaleFinalizationARCA({ sale, products, paymentResult: { totalToCharge: 300, method: "Efectivo" }, selectedOption: FISCAL_OPTION_ARCA_LABEL, transactionId: "tx-a", createMovement, roundStock: (value) => Number(value.toFixed(3)), numberFormat: new Intl.NumberFormat("es-AR") });
  assert.equal(arca.products[0].stock, 3);
  assert.equal(arca.movements[0].selectedOption, FISCAL_OPTION_ARCA_LABEL);
  assert.equal(arca.receipt.fiscalFlow, FISCAL_FLOW_ARCA);
  assert.equal(arca.receipt.fiscalStatus, FISCAL_STATUS_ARCA_INITIAL);
  const optionN = buildSaleFinalizationN({ sale, products, paymentResult: { totalToCharge: 300, method: "Efectivo" }, selectedOption: FISCAL_OPTION_N_LABEL, transactionId: "tx-n", createMovement, roundStock: (value) => Number(value.toFixed(3)), numberFormat: new Intl.NumberFormat("es-AR") });
  assert.equal(optionN.receipt.fiscalFlow, FISCAL_FLOW_N);
  assert.equal(optionN.receipt.fiscalStatus, FISCAL_STATUS_N_INITIAL);
});

test("sale transaction is idempotent and rolls back on failure", async () => {
  const processed = new Set();
  let writes = 0;
  const first = await runSaleSQLiteTransaction({ transactionId: "tx-1", processedTransactions: processed, work: async () => { writes += 1; return { ok: true }; } });
  const second = await runSaleSQLiteTransaction({ transactionId: "tx-1", processedTransactions: processed, work: async () => { writes += 1; return { ok: true }; } });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(writes, 1);
  await assert.rejects(() => runSaleSQLiteTransaction({ transactionId: "tx-fail", processedTransactions: processed, fail: true, work: async () => { writes += 1; } }));
  assert.equal(processed.has("tx-fail"), false);
  assert.equal(writes, 1);
});

test("payment step keeps draft state when returning from fiscal choice", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(source, /const \[paymentDraft, setPaymentDraft\]/);
  assert.match(source, /draftState=\{paymentDraft\}/);
  assert.match(source, /onDraftChange=\{setPaymentDraft\}/);
  assert.match(source, /const backToPaymentStep = \(\) => \{/);
  assert.match(source, /setPaymentOpen\(true\)/);
});
