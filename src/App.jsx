import { useEffect, useMemo, useRef, useState } from "react";
import FiscalInvoiceModal from "./FiscalInvoiceModal.jsx";
import FiscalHistoryModal from "./FiscalHistoryModal.jsx";
import {
  Barcode,
  CashRegister,
  CheckCircle,
  Clock,
  CreditCard,
  CurrencyDollar,
  EnvelopeSimple,
  GearSix,
  Money,
  Package,
  PencilSimple,
  Plus,
  Printer,
  ShoppingCart,
  Tag,
  Trash,
  User,
  Warning,
  X,
} from "@phosphor-icons/react";
import { exampleProductCount, inventorySeed as exampleInventorySeed } from "./data/inventorySeed.example.js";
import { userFacingErrorMessage } from "./data/errorMessages.js";
import {
  createMovement,
  createProductFromDraft,
  createSupplierFromDraft,
  adjustmentTypes,
  calculateWeightedAverage,
  calculateSalePriceFromCostAndGain,
  findProducts,
  findSuppliers,
  loadInventory,
  loadMovements,
  loadPurchases,
  loadSuppliers,
  normalizeText,
  nextInternalCode,
  parseGainPercentValue,
  parseMoneyValue,
  parseQuantityValue,
  removePurchaseItem,
  roundStock,
  saveInventory,
  saveMovements,
  savePurchases,
  saveSuppliers,
  supplierDisplayName,
  unitLabels,
  updateProduct,
  updatePurchaseItem,
  upsertPurchaseItem,
  upsertSupplier,
  validateSupplierDraft,
  validateProductDraft,
  withSupplierSearch,
} from "./data/inventoryStore.js";
import { createMasterDataSource, isDesktopRuntime } from "./data/masterDataSource.js";
import { loadPendingStockAdjustment, savePendingStockAdjustment, clearPendingStockAdjustment } from "./data/pendingStockAdjustment.js";
import { PURCHASE_DOCUMENT_TYPES, normalizePurchaseDocument, purchaseDocumentDisplay } from "./data/purchaseDocuments.js";
import {
  buildCombinedPaymentPlan,
  buildSinglePaymentPlan,
  centsToMoney,
  moneyToCents,
  optionalMoneyToCents,
  PAYMENT_METHODS,
} from "./data/paymentLogic.js";
import {
  buildSaleFinalizationARCA,
  buildSaleFinalizationN,
  createSaleFinalizationId,
  FISCAL_OPTION_ARCA_LABEL,
  FISCAL_OPTION_N_LABEL,
  TEMP_TEST_FINALIZATION_LABEL,
  runSaleSQLiteTransaction,
} from "./data/saleFinalization.js";

const owners = ["Fede", "María", "Juan"];

const exampleSaleItem = (product, qty) => ({
  id: `${product.id}-${qty}`,
  productId: product.id,
  code: product.internalCode,
  name: product.name,
  detail: product.category,
  qty,
  unit: product.unitType === "kg" ? "kg" : product.unitType === "variable" ? "$" : "un",
  unitType: product.unitType,
  unitPrice: product.salePrice ?? 300,
  controlsStock: product.controlsStock,
});

const [exampleUnitProduct, exampleKgProduct, exampleNoStockProduct] = exampleInventorySeed;

const seedItems = {
  main: [
    exampleSaleItem(exampleUnitProduct, 1),
    exampleSaleItem(exampleKgProduct, 0.25),
    exampleSaleItem(exampleNoStockProduct, 1),
  ],
  small: [
    exampleSaleItem(exampleUnitProduct, 2),
  ],
  maria: [
    exampleSaleItem(exampleKgProduct, 0.5),
  ],
  juan: [
    exampleSaleItem(exampleNoStockProduct, 1),
  ],
};

const initialSales = [
  { id: 2, owner: "Fede", customer: "Consumidor final", time: "10:24", items: seedItems.main },
  { id: 1, owner: "Fede", customer: "Cliente mostrador", time: "10:10", items: seedItems.small },
  { id: 3, owner: "María", customer: "Consumidor final", time: "10:15", items: seedItems.maria },
  { id: 4, owner: "María", customer: "Pedido reservado", time: "09:58", items: [...seedItems.small, ...seedItems.maria] },
  { id: 5, owner: "Juan", customer: "Consumidor final", time: "09:47", items: seedItems.juan },
  { id: 6, owner: "Fede", customer: "Vecino de la esquina", time: "09:31", items: [...seedItems.juan, ...seedItems.small] },
];

function createInitialSales(temporaryTestMode) {
  return temporaryTestMode || isDesktopRuntime() ? [createBlankSale(1, owners[0])] : initialSales;
}

function createInitialActiveSaleId(temporaryTestMode) {
  return temporaryTestMode || isDesktopRuntime() ? 1 : 2;
}

const money = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  minimumFractionDigits: 2,
});

const numberFormat = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 });
const saleTotal = (sale) => sale.items.reduce((sum, item) => sum + item.qty * item.unitPrice, 0);
const saleNumber = (sale) => `#${String(sale.id).padStart(4, "0")}`;
const paymentIcons = { cash: Money, transfer: CurrencyDollar, debit: CreditCard, credit: CreditCard, qr: Barcode };
const paymentMethods = PAYMENT_METHODS.map((method) => ({ ...method, icon: paymentIcons[method.key] }));

function createBlankSale(id, owner) {
  const now = new Date().toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
  return { id, owner, customer: "Consumidor final", time: now, items: [] };
}

function productDetail(item) {
  if (item.unitType === "kg") return `${numberFormat.format(item.qty)} kg × ${money.format(item.unitPrice)}/kg`;
  if (item.unitType === "variable") return "Importe variable";
  if (/^\d{8,}$/.test(item.detail)) return "";
  return item.detail;
}

function decodeScaleLabel(code) {
  const match = code.match(/^2(\d{5})(\d{6})(\d)$/);
  if (!match) return null;
  const plu = Number(match[1]);
  const amount = Number(match[2]);
  const testUnitPrice = 200;
  if (plu !== 99999 || amount <= 0) return null;
  return {
    id: `scale-${Date.now()}`,
    productId: "test-product-kg",
    code,
    name: "TEST-Producto por kilogramo",
    detail: `PLU TEST-${plu} · etiqueta sintética`,
    qty: amount / testUnitPrice,
    unit: "kg",
    unitType: "kg",
    unitPrice: testUnitPrice,
    controlsStock: false,
  };
}

function stockLabel(product) {
  if (!product.controlsStock) return "Sin control";
  return product.unitType === "kg" ? `${numberFormat.format(product.stock)} kg` : `${product.stock} un`;
}

function itemUnitLabel(item) {
  if (item.unitType === "kg") return "kg";
  if (item.unitType === "variable") return "$";
  return "un";
}

function NavItem({ icon: Icon, label, active, onClick }) {
  return (
    <button className={`nav-item ${active ? "active" : ""}`} type="button" aria-current={active ? "page" : undefined} onClick={onClick}>
      <Icon size={28} weight={active ? "fill" : "regular"} />
      <span>{label}</span>
    </button>
  );
}

function OwnerSwitch({ owner, count, selected, onClick }) {
  return (
    <button className={`owner-switch ${selected ? "selected" : ""}`} onClick={onClick} type="button">
      <User size={21} weight={selected ? "fill" : "regular"} />
      <span>{owner}</span>
      <span className="owner-count">{count}</span>
    </button>
  );
}

const defaultPaymentDraft = { mode: "method", selectedMethod: null, firstMethod: "cash", secondMethod: "transfer", firstAmount: "", cashReceived: "" };

function centsLabel(cents) {
  return money.format(centsToMoney(cents));
}

function methodName(method) {
  return paymentMethods.find((item) => item.key === method)?.label ?? method;
}

function PaymentModal({ subtotal, onClose, onComplete, draftState, onDraftChange }) {
  const modalRef = useRef(null);
  const firstButtonRef = useRef(null);
  const [mode, setMode] = useState(draftState?.mode ?? "method");
  const [selectedMethod, setSelectedMethod] = useState(draftState?.selectedMethod ?? null);
  const [firstMethod, setFirstMethod] = useState(draftState?.firstMethod ?? "cash");
  const [secondMethod, setSecondMethod] = useState(draftState?.secondMethod ?? "transfer");
  const [firstAmount, setFirstAmount] = useState(draftState?.firstAmount ?? "");
  const [cashReceived, setCashReceived] = useState(draftState?.cashReceived ?? "");
  const subtotalCents = useMemo(() => moneyToCents(subtotal, "subtotal"), [subtotal]);
  const includesCash = mode === "single" && selectedMethod === "cash";
  const cashReceivedCents = useMemo(() => {
    if (!includesCash) return null;
    try {
      return optionalMoneyToCents(cashReceived, "dinero recibido") ?? 0;
    } catch {
      return null;
    }
  }, [cashReceived, includesCash]);

  const paymentState = useMemo(() => {
    try {
      if (mode === "single" && selectedMethod) {
        return { plan: buildSinglePaymentPlan({ subtotalCents, method: selectedMethod, cashReceivedCents }), error: "" };
      }
      if (mode === "combined") {
        const firstAmountCents = optionalMoneyToCents(firstAmount, "primer importe");
        if (firstAmountCents == null) return { plan: null, error: "Ingresá el importe del primer medio." };
        return { plan: buildCombinedPaymentPlan({ subtotalCents, firstMethod, secondMethod, firstAmountCents }), error: "" };
      }
      return { plan: null, error: "" };
    } catch (error) {
      return { plan: null, error: error?.message ?? "Revisá los importes ingresados." };
    }
  }, [cashReceivedCents, firstAmount, firstMethod, mode, secondMethod, selectedMethod, subtotalCents]);

  const plan = paymentState.plan;
  const firstAmountCents = useMemo(() => {
    try {
      return optionalMoneyToCents(firstAmount, "primer importe");
    } catch {
      return null;
    }
  }, [firstAmount]);
  const secondAmountCents = mode === "combined" && firstAmountCents != null ? subtotalCents - firstAmountCents : null;
  const cashPayment = plan?.payments.find((payment) => payment.method === "cash");
  const cashError = includesCash && cashReceivedCents == null ? "Ingresá un importe válido." : "";

  useEffect(() => {
    firstButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    onDraftChange({ mode, selectedMethod, firstMethod, secondMethod, firstAmount, cashReceived });
  }, [mode, selectedMethod, firstMethod, secondMethod, firstAmount, cashReceived, onDraftChange]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab" || !modalRef.current) return;
      const focusable = Array.from(modalRef.current.querySelectorAll("button:not(:disabled), input:not(:disabled)"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const chooseMethod = (key) => {
    setSelectedMethod(key);
    setMode("single");
    setCashReceived("");
  };

  const startCombined = () => {
    setMode("combined");
    setSelectedMethod(null);
  };

  const submitPayment = (event) => {
    event.preventDefault();
    if (!plan || cashError) return;
    onComplete({ ...plan, draftState: { mode, selectedMethod, firstMethod, secondMethod, firstAmount, cashReceived } });
  };

  const renderPaymentCard = (payment) => {
    const adjustmentLabel = payment.adjustmentCents < 0 ? "Descuento" : "Recargo";
    return (
      <article className="payment-card" key={payment.method}>
        <strong>{methodName(payment.method)}</strong>
        <div><span>Parte de la compra</span><b>{centsLabel(payment.baseAmountCents)}</b></div>
        {payment.adjustmentCents !== 0 && <div className={payment.adjustmentCents < 0 ? "discount-row" : "surcharge-row"}><span>{adjustmentLabel}</span><b>{payment.adjustmentCents < 0 ? "-" : "+"} {centsLabel(Math.abs(payment.adjustmentCents))}</b></div>}
        <div><span>A cobrar</span><b>{centsLabel(payment.payableAmountCents)}</b></div>
      </article>
    );
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section ref={modalRef} className="payment-modal" role="dialog" aria-modal="true" aria-labelledby="payment-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">Finalizar venta</span>
            <h2 id="payment-title">Elegí cómo paga el cliente</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Cerrar"><X size={22} /></button>
        </div>

        {mode === "method" && (
          <>
            <div className="quick-payments" aria-label="Elegir método de pago">
              {paymentMethods.map(({ key, label, icon: Icon }, index) => (
                <button ref={index === 0 ? firstButtonRef : null} key={key} type="button" onClick={() => chooseMethod(key)}>
                  <Icon size={24} /> {label}
                </button>
              ))}
            </div>
            <button className="combined-toggle" type="button" onClick={startCombined}>Pago combinado</button>
          </>
        )}

        {mode === "single" && selectedMethod && (
          <form className="payment-flow" onSubmit={submitPayment}>
            <div className="payment-flow-body">
              <div className="method-panel">
                <button className="back-link" type="button" onClick={() => { setMode("method"); setSelectedMethod(null); }}>Cambiar método</button>
                <strong>{methodName(selectedMethod)}</strong>
              </div>
              {plan?.payments.map(renderPaymentCard)}
              {selectedMethod === "cash" && (
                <label className="payment-field">
                  <span>Dinero recibido</span>
                  <div className="amount-input"><span>$</span><input autoFocus inputMode="decimal" value={cashReceived} onChange={(event) => setCashReceived(event.target.value)} /></div>
                  {cashError && <small className="field-error">{cashError}</small>}
                </label>
              )}
              {paymentState.error && <p className="allocation-warning">{paymentState.error}</p>}
            </div>
            <div className="payment-modal-footer">
              <PaymentSummary plan={plan} cashPayment={cashPayment} />
              <button className="confirm-payment" disabled={!plan || Boolean(cashError)} type="submit">
                <CheckCircle size={23} weight="fill" /> Cobrar {plan ? centsLabel(plan.totalCents) : centsLabel(subtotalCents)}
              </button>
            </div>
          </form>
        )}

        {mode === "combined" && (
          <form className="payment-flow" onSubmit={submitPayment}>
            <div className="payment-flow-body">
              <button className="back-link" type="button" onClick={() => setMode("method")}>Volver a métodos simples</button>
              <div className="combined-builder">
                <label>
                  <span>Primer medio</span>
                  <select value={firstMethod} onChange={(event) => setFirstMethod(event.target.value)}>
                    {paymentMethods.map((method) => <option key={method.key} value={method.key}>{method.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>Segundo medio</span>
                  <select value={secondMethod} onChange={(event) => setSecondMethod(event.target.value)}>
                    {paymentMethods.map((method) => <option key={method.key} value={method.key}>{method.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>Parte de la compra del primer medio</span>
                  <div className="amount-input"><span>$</span><input autoFocus inputMode="decimal" value={firstAmount} onChange={(event) => setFirstAmount(event.target.value)} /></div>
                </label>
                <label>
                  <span>Parte de la compra del segundo medio</span>
                  <div className="amount-input"><span>$</span><input readOnly value={secondAmountCents != null && secondAmountCents > 0 ? centsToMoney(secondAmountCents).toFixed(2) : ""} /></div>
                </label>
              </div>
              {plan?.payments.map(renderPaymentCard)}
              {paymentState.error && <p className="allocation-warning">{paymentState.error}</p>}
            </div>
            <div className="payment-modal-footer">
              <PaymentSummary plan={plan} cashPayment={cashPayment} />
              <button className="confirm-payment" disabled={!plan || Boolean(cashError)} type="submit">
                <CheckCircle size={23} weight="fill" /> Cobrar {plan ? centsLabel(plan.totalCents) : centsLabel(subtotalCents)}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

function PaymentSummary({ plan, cashPayment }) {
  if (!plan) return null;
  return (
    <div className="payment-summary compact-summary">
      <div><span>Subtotal original</span><strong>{centsLabel(plan.subtotalCents)}</strong></div>
      {plan.discountCents > 0 && <div className="discount-row"><span>Descuento efectivo/transferencia</span><strong>- {centsLabel(plan.discountCents)}</strong></div>}
      {plan.surchargeCents > 0 && <div className="surcharge-row"><span>Recargo crédito</span><strong>+ {centsLabel(plan.surchargeCents)}</strong></div>}
      {plan.payments.map((payment) => <div key={payment.method}><span>{payment.label}</span><strong>{centsLabel(payment.payableAmountCents)}</strong></div>)}
      {cashPayment?.receivedAmountCents != null && <div><span>Dinero recibido</span><strong>{centsLabel(cashPayment.receivedAmountCents)}</strong></div>}
      {cashPayment?.changeCents != null && <div><span>Vuelto</span><strong>{centsLabel(Math.max(0, cashPayment.changeCents))}</strong></div>}
      <div className="modal-total"><span>Total final</span><strong>{centsLabel(plan.totalCents)}</strong></div>
    </div>
  );
}

function FiscalChoiceModal({ total, processing, error, temporaryTestMode, onBack, onSelect }) {
  const firstButtonRef = useRef(null);
  useEffect(() => {
    firstButtonRef.current?.focus();
    const onKey = (event) => {
      if (event.key === "Escape") onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onBack}>
      <section className="fiscal-modal" role="dialog" aria-modal="true" aria-labelledby="fiscal-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">Facturación</span>
            <h2 id="fiscal-title">Elegí cómo facturar</h2>
          </div>
          <button className="icon-button" type="button" onClick={onBack} aria-label="Volver al pago"><X size={22} /></button>
        </div>
        <div className="fiscal-total"><span>Total a cobrar</span><strong>{money.format(total)}</strong></div>
        {temporaryTestMode && <p className="temporary-fiscal-note">Modo temporal: esta acción solo finaliza una venta de prueba. No emite comprobantes fiscales ni realiza efectos externos.</p>}
        {error && <p className="allocation-warning">{error}</p>}
        <div className="fiscal-actions">
          {temporaryTestMode ? (
            <>
            <button type="button" disabled={processing} onClick={() => onSelect(FISCAL_OPTION_ARCA_LABEL)}>Factura A/B · vista previa sin emisión</button>
            <button ref={firstButtonRef} type="button" disabled={processing} onClick={() => onSelect(TEMP_TEST_FINALIZATION_LABEL)}>
              {TEMP_TEST_FINALIZATION_LABEL}
            </button>
            </>
          ) : (
            <>
              <button ref={firstButtonRef} type="button" disabled={processing} onClick={() => onSelect(FISCAL_OPTION_ARCA_LABEL)}>
                {FISCAL_OPTION_ARCA_LABEL}
              </button>
              <button type="button" disabled={processing} onClick={() => onSelect(FISCAL_OPTION_N_LABEL)}>
                {FISCAL_OPTION_N_LABEL}
              </button>
            </>
          )}
        </div>
        <button className="back-link fiscal-back" type="button" disabled={processing} onClick={onBack}>Volver al paso anterior</button>
      </section>
    </div>
  );
}

function DeleteSaleModal({ sale, onClose, onConfirm }) {
  const productCount = sale.items.length;
  const total = saleTotal(sale);
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="delete-modal" role="dialog" aria-modal="true" aria-labelledby="delete-sale-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">Eliminar venta</span>
            <h2 id="delete-sale-title">Confirmar eliminación</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Cerrar"><X size={22} /></button>
        </div>
        <div className="delete-summary">
          <div><span>Venta</span><strong>{saleNumber(sale)}</strong></div>
          <div><span>Productos</span><strong>{productCount}</strong></div>
          <div><span>Importe total</span><strong>{money.format(total)}</strong></div>
        </div>
        <p className="delete-warning">Esta acción no se puede deshacer.</p>
        <div className="delete-actions">
          <button type="button" onClick={onClose}>Conservar venta</button>
          <button className="danger-action" type="button" onClick={() => onConfirm(sale)}><Trash size={20} /> Eliminar venta</button>
        </div>
      </section>
    </div>
  );
}

function StockWarningModal({ items, onClose, onContinue }) {
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="delete-modal" role="dialog" aria-modal="true" aria-labelledby="stock-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">Stock insuficiente</span>
            <h2 id="stock-title">Revisar existencias</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Cerrar"><X size={22} /></button>
        </div>
        <div className="stock-warning-list">
          {items.map((item) => (
            <div key={item.id}>
              <strong>{item.name}</strong>
              <span>Disponible {numberFormat.format(item.available)} · Venta {numberFormat.format(item.qty)} {itemUnitLabel(item)}</span>
            </div>
          ))}
        </div>
        <p className="delete-warning">Podés continuar y dejar el stock en negativo para corregirlo después.</p>
        <div className="delete-actions">
          <button type="button" onClick={onClose}>Volver</button>
          <button className="danger-action" type="button" onClick={onContinue}>Continuar igual</button>
        </div>
      </section>
    </div>
  );
}

function ProductAmountModal({ product, mode, onClose, onConfirm }) {
  const needsWeight = product.unitType === "kg";
  const needsVariableAmount = product.unitType === "variable";
  const [quantity, setQuantity] = useState(needsWeight ? "" : "1");
  const [price, setPrice] = useState(product.salePrice ?? "");
  const [submitted, setSubmitted] = useState(false);
  const parsedQty = needsVariableAmount ? 1 : parseQuantityValue(quantity, product.unitType);
  const parsedPrice = parseMoneyValue(price);
  const ready = needsVariableAmount ? parsedPrice > 0 : parsedQty && parsedPrice > 0;
  const subtotal = ready ? parsedQty * parsedPrice : 0;

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = (event) => {
    event.preventDefault();
    if (!ready || submitted) return;
    setSubmitted(true);
    onConfirm(product, parsedQty, parsedPrice, mode);
  };

  const title = needsVariableAmount ? "Ingresar importe" : needsWeight ? "Ingresar peso" : "Confirmar producto";
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <form className="product-modal" role="dialog" aria-modal="true" aria-labelledby="product-modal-title" onMouseDown={(event) => event.stopPropagation()} onSubmit={submit}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">{unitLabels[product.unitType]}</span>
            <h2 id="product-modal-title">{title}</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Cerrar"><X size={22} /></button>
        </div>
        <div className="product-modal-name">
          <strong>{product.name}</strong>
          <span>Código interno {product.internalCode}</span>
        </div>
        {!needsVariableAmount && (
          <label className="field">
            <span>{needsWeight ? "Peso en kg" : "Cantidad"}</span>
            <input autoFocus inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
          </label>
        )}
        <label className="field">
          <span>{needsVariableAmount ? "Importe en pesos" : needsWeight ? "Precio por kilogramo" : "Precio unitario"}</span>
          <input autoFocus={needsVariableAmount || product.salePrice == null} inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
        </label>
        {!ready && <p className="allocation-warning">Ingresá valores mayores que cero.</p>}
        {ready && !needsVariableAmount && <div className="modal-total"><span>Importe</span><strong>{money.format(subtotal)}</strong></div>}
        <button className="confirm-payment" type="submit" disabled={!ready || submitted}>
          <Plus size={22} /> Agregar a la venta
        </button>
      </form>
    </div>
  );
}

const emptyProductDraft = (products) => ({
  name: "",
  internalCode: nextInternalCode(products),
  barcode: "",
  category: "Sin clasificar",
  unitType: "unit",
  salePrice: null,
  averageCost: null,
  gainPercent: null,
  stockMin: null,
  controlsStock: true,
  active: true,
});

function ProductFormModal({ products, product, onClose, onSave }) {
  const editing = Boolean(product);
  const [draft, setDraft] = useState(() => product ? { ...product } : emptyProductDraft(products));
  const [errors, setErrors] = useState({});
  const normalizeDraft = (value) => ({
    ...value,
    name: String(value.name ?? "").trim(),
    internalCode: String(value.internalCode ?? "").trim(),
    barcode: String(value.barcode ?? "").trim(),
    category: String(value.category ?? "Sin clasificar").trim() || "Sin clasificar",
    salePrice: parseMoneyValue(value.salePrice),
    averageCost: parseMoneyValue(value.averageCost),
    gainPercent: parseGainPercentValue(value.gainPercent),
    stockMin: parseQuantityValue(value.stockMin, value.unitType),
    controlsStock: value.unitType !== "variable" && value.controlsStock !== false,
  });
  const comparableFields = ["name", "internalCode", "barcode", "category", "unitType", "salePrice", "averageCost", "gainPercent", "stockMin", "controlsStock", "active"];
  const normalizedDraft = normalizeDraft(draft);
  const normalizedProduct = product ? normalizeDraft(product) : null;
  const baseCost = normalizedDraft.lastPurchaseCost ?? normalizedDraft.averageCost;
  const automaticSalePrice = calculateSalePriceFromCostAndGain(baseCost, normalizedDraft.gainPercent);
  const hasChanges = !editing || comparableFields.some((field) => normalizedDraft[field] !== normalizedProduct[field]);
  const setField = (key, value) => {
    setDraft((current) => {
      const next = { ...current, [key]: value };
      if (key === "unitType" && value === "variable") return { ...next, controlsStock: false, stock: null };
      return next;
    });
  };
  useEffect(() => {
    const onKey = (event) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const submit = (event) => {
    event.preventDefault();
    if (editing && !hasChanges) return;
    const normalized = {
      ...normalizedDraft,
      salePrice: automaticSalePrice ?? normalizedDraft.salePrice,
      lastPurchaseCost: normalizedDraft.lastPurchaseCost ?? normalizedDraft.averageCost,
    };
    const nextErrors = validateProductDraft(normalized, products, product?.id);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    onSave(editing ? { ...product, ...normalized } : createProductFromDraft(normalized, products));
  };
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <form className="product-modal wide-modal" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()} onSubmit={submit}>
        <div className="modal-header">
          <div><span className="eyebrow">{editing ? "Editar" : "Nuevo producto"}</span><h2>{editing ? draft.name : "Crear producto"}</h2></div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Cerrar"><X size={22} /></button>
        </div>
        <div className="editor-grid">
          <label><span>Nombre *</span><input value={draft.name} onChange={(event) => setField("name", event.target.value)} />{errors.name && <small className="field-error">{errors.name}</small>}</label>
          <label><span>Código interno *</span><input value={draft.internalCode} onChange={(event) => setField("internalCode", event.target.value.trim())} />{errors.internalCode && <small className="field-error">{errors.internalCode}</small>}</label>
          <label><span>Código de barras</span><input value={draft.barcode ?? ""} onChange={(event) => setField("barcode", event.target.value.trim())} />{errors.barcode && <small className="field-error">{errors.barcode}</small>}</label>
          <label><span>Rubro</span><input value={draft.category ?? ""} onChange={(event) => setField("category", event.target.value || "Sin clasificar")} /></label>
          <label><span>Unidad</span><select value={draft.unitType} onChange={(event) => setField("unitType", event.target.value)}><option value="unit">Unidad</option><option value="kg">Kilogramo</option><option value="variable">Importe variable</option></select></label>
          <label><span>Precio de venta</span><input inputMode="decimal" value={draft.salePrice ?? ""} onChange={(event) => setField("salePrice", event.target.value)} />{errors.salePrice && <small className="field-error">{errors.salePrice}</small>}</label>
          <label><span>Precio de costo</span><input inputMode="decimal" value={draft.averageCost ?? ""} onChange={(event) => setField("averageCost", event.target.value)} />{errors.averageCost && <small className="field-error">{errors.averageCost}</small>}</label>
          <label><span>Ganancia sobre costo (%)</span><input inputMode="decimal" value={draft.gainPercent ?? ""} onChange={(event) => setField("gainPercent", event.target.value)} />{errors.gainPercent && <small className="field-error">{errors.gainPercent}</small>}</label>
          <div className="price-preview"><span>Precio calculado</span><strong>{automaticSalePrice == null ? "Sin datos" : money.format(automaticSalePrice)}</strong><small>Base: {baseCost == null ? "sin costo" : money.format(baseCost)}</small></div>
          <label><span>Stock mínimo</span><input inputMode="decimal" value={draft.stockMin ?? ""} onChange={(event) => setField("stockMin", event.target.value)} />{errors.stockMin && <small className="field-error">{errors.stockMin}</small>}</label>
          <label className="check-field"><input type="checkbox" checked={draft.controlsStock !== false && draft.unitType !== "variable"} disabled={draft.unitType === "variable"} onChange={(event) => setField("controlsStock", event.target.checked)} /><span>Controla stock</span></label>
          <label className="check-field"><input type="checkbox" checked={draft.active !== false} onChange={(event) => setField("active", event.target.checked)} /><span>Activo</span></label>
        </div>
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button className="confirm-payment" type="submit" disabled={editing && !hasChanges}>{editing ? "Guardar cambios" : "Crear producto"}</button></div>
      </form>
    </div>
  );
}

function ProductsView({ products, selectedProductId, setSelectedProductId, onProductSave, onProductChange, onAdjustment, movements, temporaryTestMode, stockRecoveryBlocked }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [unit, setUnit] = useState("all");
  const [state, setState] = useState("active");
  const [special, setSpecial] = useState("all");
  const [modalProduct, setModalProduct] = useState(null);
  const [creating, setCreating] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjust, setAdjust] = useState({ type: "initial", qty: "", reason: "", owner: owners[0] });
  const [adjustmentSaving, setAdjustmentSaving] = useState(false);
  const [adjustmentError, setAdjustmentError] = useState("");
  const adjustmentSubmitting = useRef(false);
  const selectedProduct = products.find((product) => product.id === selectedProductId) ?? products[0];
  const categories = useMemo(() => Array.from(new Set(products.map((product) => product.category || "Sin clasificar"))).sort().slice(0, 80), [products]);
  const visibleProducts = useMemo(() => {
    const clean = normalizeText(query);
    return products.filter((product) => {
      if (state === "active" && product.active === false) return false;
      if (state === "inactive" && product.active !== false) return false;
      if (category !== "all" && product.category !== category) return false;
      if (unit !== "all" && product.unitType !== unit) return false;
      if (special === "no-price" && product.salePrice != null) return false;
      if (special === "low-stock" && (!product.controlsStock || product.stockMin == null || product.stock > product.stockMin)) return false;
      return !clean || product.searchText.includes(clean);
    }).slice(0, 160);
  }, [products, query, category, unit, state, special]);
  const productMovements = movements.filter((movement) => movement.productId === selectedProduct?.id).slice(0, 18);
  const productBaseCost = selectedProduct?.lastPurchaseCost ?? selectedProduct?.averageCost;

  const submitAdjustment = async (event) => {
    event.preventDefault();
    if (adjustmentSubmitting.current) return;
    if (stockRecoveryBlocked) return;
    if (!selectedProduct?.controlsStock || !adjust.reason.trim()) return;
    const qty = parseQuantityValue(adjust.qty, selectedProduct.unitType);
    if (!qty) return;
    if (!isDesktopRuntime() || temporaryTestMode) {
      onAdjustment(selectedProduct, adjust.type, qty, adjust.reason.trim(), adjust.owner);
      setAdjust({ type: "initial", qty: "", reason: "", owner: adjust.owner });
      setAdjustOpen(false);
      return;
    }
    adjustmentSubmitting.current = true;
    setAdjustmentSaving(true);
    setAdjustmentError("");
    try {
      await onAdjustment(selectedProduct, adjust.type, qty, adjust.reason.trim(), adjust.owner);
      setAdjust({ type: "initial", qty: "", reason: "", owner: adjust.owner });
      setAdjustOpen(false);
    } catch (error) {
      setAdjustmentError(userFacingErrorMessage(error, "No pudimos confirmar el ajuste. Intentá nuevamente."));
    } finally {
      adjustmentSubmitting.current = false;
      setAdjustmentSaving(false);
    }
  };

  if (!selectedProduct) return null;
  return (
    <section className="products-view">
      <header className="products-header">
        <div><h1>PRODUCTOS</h1><span>{products.length} productos disponibles{temporaryTestMode ? " · fixtures temporales TEST" : !isDesktopRuntime() ? ` · ${exampleProductCount} de ejemplo` : ""}</span></div>
        <button className="primary-small" type="button" onClick={() => setCreating(true)}><Plus size={18} /> Nuevo producto</button>
        <div className="products-search"><Barcode size={22} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar por código, barras o nombre" /></div>
      </header>
      <div className="filters-row">
        <select value={category} onChange={(event) => setCategory(event.target.value)}><option value="all">Todos los rubros</option>{categories.map((item) => <option key={item} value={item}>{item}</option>)}</select>
        <select value={unit} onChange={(event) => setUnit(event.target.value)}><option value="all">Todas las unidades</option><option value="unit">Unidad</option><option value="kg">Kilogramo</option><option value="variable">Importe variable</option></select>
        <select value={state} onChange={(event) => setState(event.target.value)}><option value="active">Activos</option><option value="inactive">Inactivos</option><option value="all">Todos</option></select>
        <select value={special} onChange={(event) => setSpecial(event.target.value)}><option value="all">Sin filtro</option><option value="no-price">Sin precio</option><option value="low-stock">Stock bajo</option></select>
      </div>
      <div className="products-layout">
        <div className="products-table">
          <div className="products-row table-head"><span>Código</span><span>Producto</span><span>Venta</span><span>Unidad</span><span>Stock</span></div>
          {visibleProducts.map((product) => (
            <button className={`products-row ${product.id === selectedProduct.id ? "selected" : ""}`} type="button" key={product.id} disabled={adjustmentSaving} onClick={() => setSelectedProductId(product.id)}>
              <span>{product.internalCode}</span><strong>{product.name}</strong><span>{product.salePrice == null ? "Sin precio" : money.format(product.salePrice)}</span><span>{unitLabels[product.unitType]}</span><span>{stockLabel(product)}</span>
            </button>
          ))}
        </div>
        <aside className="product-editor">
          <div className="editor-title"><div><span className="eyebrow">Detalle</span><h2>{selectedProduct.name}</h2></div>{selectedProduct.isGeneric && <span className="generic-badge">Genérico</span>}</div>
          <div className="product-kpis">
            <div><span>Stock actual</span><strong>{stockLabel(selectedProduct)}</strong></div>
            <div><span>Stock mínimo</span><strong>{selectedProduct.stockMin == null ? "Sin mínimo" : numberFormat.format(selectedProduct.stockMin)}</strong></div>
            <div><span>Precio</span><strong>{selectedProduct.salePrice == null ? "Pendiente" : money.format(selectedProduct.salePrice)}</strong></div>
            <div><span>Costo promedio</span><strong>{money.format(selectedProduct.averageCost || 0)}</strong></div>
            <div><span>Último costo</span><strong>{productBaseCost == null ? "Sin datos" : money.format(productBaseCost)}</strong></div>
            <div><span>Ganancia sobre costo (%)</span><strong>{selectedProduct.gainPercent == null ? "Sin datos" : `${numberFormat.format(selectedProduct.gainPercent)}%`}</strong></div>
            <div><span>Costo</span><strong>{selectedProduct.costPendingReview ? "Pendiente de revisión" : "Revisado"}</strong></div>
          </div>
          <div className="editor-grid">
            <label><span>Código interno</span><input disabled={adjustmentSaving} value={selectedProduct.internalCode} onChange={(event) => onProductChange(selectedProduct.id, { internalCode: event.target.value.trim() })} /></label>
            <label><span>Código de barras</span><input disabled={adjustmentSaving} value={selectedProduct.barcode} onChange={(event) => onProductChange(selectedProduct.id, { barcode: event.target.value.trim() })} /></label>
            <label><span>Precio de venta</span><input disabled={adjustmentSaving} inputMode="decimal" value={selectedProduct.salePrice ?? ""} onChange={(event) => onProductChange(selectedProduct.id, { salePrice: parseMoneyValue(event.target.value) })} /></label>
            <label><span>Ganancia sobre costo (%)</span><input disabled={adjustmentSaving} value={selectedProduct.gainPercent ?? ""} onChange={(event) => onProductChange(selectedProduct.id, { gainPercent: parseGainPercentValue(event.target.value) })} /></label>
            <label><span>Rubro</span><input disabled={adjustmentSaving} value={selectedProduct.category} onChange={(event) => onProductChange(selectedProduct.id, { category: event.target.value || "Sin clasificar" })} /></label>
          </div>
          <div className="detail-actions">
            <button type="button" disabled={adjustmentSaving} onClick={() => setModalProduct(selectedProduct)}><PencilSimple size={18} /> Editar</button>
            {selectedProduct.controlsStock && <button type="button" disabled={adjustmentSaving || stockRecoveryBlocked} onClick={() => setAdjustOpen((value) => !value)}>Ajustar stock</button>}
            <button type="button" disabled={adjustmentSaving} onClick={() => onProductChange(selectedProduct.id, { active: selectedProduct.active === false })}>{selectedProduct.active === false ? "Activar" : "Desactivar"}</button>
          </div>
          {adjustOpen && selectedProduct.controlsStock && (
            <form className="movement-form secondary-form" onSubmit={submitAdjustment}>
              <strong>Ajuste excepcional</strong>
              <select disabled={adjustmentSaving} value={adjust.type} onChange={(event) => setAdjust((current) => ({ ...current, type: event.target.value }))}>{adjustmentTypes.map((type) => <option value={type.key} key={type.key}>{type.label}</option>)}</select>
              <input disabled={adjustmentSaving} inputMode="decimal" value={adjust.qty} onChange={(event) => setAdjust((current) => ({ ...current, qty: event.target.value }))} placeholder={selectedProduct.unitType === "kg" ? "Cantidad en kg" : "Cantidad"} />
              <input disabled={adjustmentSaving} value={adjust.reason} onChange={(event) => setAdjust((current) => ({ ...current, reason: event.target.value }))} placeholder="Motivo obligatorio" />
              <select disabled={adjustmentSaving} value={adjust.owner} onChange={(event) => setAdjust((current) => ({ ...current, owner: event.target.value }))}>{owners.map((owner) => <option key={owner}>{owner}</option>)}</select>
              <button type="submit" disabled={adjustmentSaving || stockRecoveryBlocked}>{adjustmentSaving ? "Guardando..." : "Registrar ajuste"}</button>
              {adjustmentError && <p role="alert">{adjustmentError}</p>}
            </form>
          )}
          <div className="movement-history">
            <strong>Historial</strong>
            {productMovements.length === 0 ? <span>Sin movimientos registrados.</span> : productMovements.map((movement) => (
              <div key={movement.id}><span>{new Date(movement.at).toLocaleString("es-AR")} · {adjustmentTypes.find((type) => type.key === movement.type)?.label ?? movement.type}</span><strong>{movement.note ?? movement.reason}</strong><small>{movement.stockBefore ?? ""} → {movement.stockAfter ?? ""} · {movement.owner || "Sin dueño"}</small></div>
            ))}
          </div>
        </aside>
      </div>
      {(creating || modalProduct) && <ProductFormModal products={products} product={modalProduct} onClose={() => { setCreating(false); setModalProduct(null); }} onSave={async (saved) => { const persisted = await onProductSave(saved, Boolean(modalProduct)); setCreating(false); setModalProduct(null); setSelectedProductId(persisted.id); }} />}
    </section>
  );
}

const emptySupplierDraft = {
  name: "",
  legalName: "",
  cuit: "",
  phone: "",
  email: "",
  address: "",
  contactName: "",
  notes: "",
  active: true,
};

function SupplierFormModal({ suppliers, supplier, onClose, onSave }) {
  const [draft, setDraft] = useState(() => supplier ? { ...emptySupplierDraft, ...supplier } : emptySupplierDraft);
  const [touched, setTouched] = useState(false);
  const nameRef = useRef(null);
  const { errors, warnings } = validateSupplierDraft(draft, suppliers, supplier?.id ?? null);
  const changed = JSON.stringify({ ...emptySupplierDraft, ...supplier }) !== JSON.stringify(draft);
  const ready = !Object.keys(errors).length;

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!changed || window.confirm("Hay cambios sin guardar. ¿Cerrar igualmente?")) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [changed, onClose]);

  const setField = (key, value) => {
    setTouched(true);
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const submit = (event) => {
    event.preventDefault();
    setTouched(true);
    if (!ready) return;
    onSave(draft);
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => { if (!changed || window.confirm("Hay cambios sin guardar. ¿Cerrar igualmente?")) onClose(); }}>
      <form className="product-modal wide-modal supplier-modal" onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="supplier-form-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div><span className="eyebrow">Proveedor</span><h2 id="supplier-form-title">{supplier ? "Editar proveedor" : "Nuevo proveedor"}</h2></div>
          <button className="icon-button" type="button" onClick={() => { if (!changed || window.confirm("Hay cambios sin guardar. ¿Cerrar igualmente?")) onClose(); }} aria-label="Cerrar"><X size={22} /></button>
        </div>
        <div className="editor-grid supplier-form-grid">
          <label><span>Nombre comercial *</span><input ref={nameRef} value={draft.name} onChange={(event) => setField("name", event.target.value)} />{touched && errors.name && <small className="field-error">{errors.name}</small>}{warnings.name && <small className="field-warning">{warnings.name}</small>}</label>
          <label><span>Razón social</span><input value={draft.legalName} onChange={(event) => setField("legalName", event.target.value)} /></label>
          <label><span>CUIT</span><input value={draft.cuit} onChange={(event) => setField("cuit", event.target.value)} />{touched && errors.cuit && <small className="field-error">{errors.cuit}</small>}</label>
          <label><span>Teléfono o WhatsApp</span><input value={draft.phone} onChange={(event) => setField("phone", event.target.value)} /></label>
          <label><span>Email</span><input value={draft.email} onChange={(event) => setField("email", event.target.value)} />{touched && errors.email && <small className="field-error">{errors.email}</small>}</label>
          <label><span>Contacto</span><input value={draft.contactName} onChange={(event) => setField("contactName", event.target.value)} /></label>
          <label><span>Dirección</span><input value={draft.address} onChange={(event) => setField("address", event.target.value)} /></label>
          <label><span>Observaciones</span><input value={draft.notes} onChange={(event) => setField("notes", event.target.value)} /></label>
        </div>
        <label className="check-field supplier-active"><input type="checkbox" checked={draft.active !== false} onChange={(event) => setField("active", event.target.checked)} /> Activo</label>
        <div className="modal-actions">
          <button type="button" onClick={() => { if (!changed || window.confirm("Hay cambios sin guardar. ¿Cerrar igualmente?")) onClose(); }}>Cancelar</button>
          <button className="confirm-payment" type="submit" disabled={!ready}>Guardar proveedor</button>
        </div>
      </form>
    </div>
  );
}

function SuppliersView({ suppliers, purchases, onSaveSupplier, onToggleSupplier }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("active");
  const [editing, setEditing] = useState(null);
  const [selectedId, setSelectedId] = useState(() => suppliers[0]?.id ?? null);
  const includeInactive = filter === "all" || filter === "inactive";
  const visible = useMemo(() => findSuppliers(suppliers, query, 500, { includeInactive }).filter((supplier) => filter === "inactive" ? supplier.active === false : true), [suppliers, query, includeInactive, filter]);
  const selected = suppliers.find((supplier) => supplier.id === selectedId) ?? visible[0] ?? null;
  const related = selected ? purchases.filter((purchase) => purchase.supplierId === selected.id) : [];
  const lastPurchase = related.map((purchase) => purchase.confirmedAt ?? purchase.date).filter(Boolean).sort().at(-1);
  const totalPurchased = related.reduce((sum, purchase) => sum + (Number(purchase.total) || 0), 0);

  useEffect(() => {
    if (!selectedId && visible[0]) setSelectedId(visible[0].id);
  }, [selectedId, visible]);

  return (
    <section className="products-view suppliers-view">
      <header className="products-header">
        <div><h1>PROVEEDORES</h1><span>Contactos para compras y comprobantes</span></div>
        <button className="primary-small" type="button" onClick={() => setEditing({})}><Plus size={18} /> Nuevo proveedor</button>
        <div className="products-search"><User size={20} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar por nombre, CUIT, teléfono o contacto" /></div>
      </header>
      <div className="filters-row supplier-filters">
        <select value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="active">Activos</option>
          <option value="inactive">Inactivos</option>
          <option value="all">Todos</option>
        </select>
      </div>
      <div className="suppliers-layout">
        <div className="suppliers-list">
          {visible.length === 0 ? <div className="empty-panel"><strong>Todavía no hay proveedores</strong><span>Creá el primero desde “Nuevo proveedor”.</span></div> : visible.map((supplier) => (
            <button className={`supplier-row ${selected?.id === supplier.id ? "selected" : ""}`} type="button" key={supplier.id} onClick={() => setSelectedId(supplier.id)}>
              <strong>{supplier.name}</strong>
              <span>{[supplier.phone, supplier.cuit && `CUIT ${supplier.cuit}`, supplier.contactName].filter(Boolean).join(" · ") || "Sin datos secundarios"}</span>
              {supplier.active === false && <small>Inactivo</small>}
            </button>
          ))}
        </div>
        <aside className="product-editor supplier-detail">
          {!selected ? <div className="empty-panel"><strong>Sin proveedor seleccionado</strong></div> : (
            <>
              <div className="detail-title"><span>Proveedor</span><h2>{selected.name}</h2></div>
              <div className="product-kpis supplier-kpis">
                <div><span>Compras</span><strong>{related.length}</strong></div>
                <div><span>Última compra</span><strong>{lastPurchase || "Sin datos"}</strong></div>
                <div><span>Total comprado</span><strong>{money.format(totalPurchased)}</strong></div>
              </div>
              <div className="supplier-fields">
                {selected.legalName && <p><span>Razón social</span><strong>{selected.legalName}</strong></p>}
                {selected.cuit && <p><span>CUIT</span><strong>{selected.cuit}</strong></p>}
                {selected.phone && <p><span>Teléfono</span><strong>{selected.phone}</strong></p>}
                {selected.email && <p><span>Email</span><strong>{selected.email}</strong></p>}
                {selected.contactName && <p><span>Contacto</span><strong>{selected.contactName}</strong></p>}
                {selected.address && <p><span>Dirección</span><strong>{selected.address}</strong></p>}
                {selected.notes && <p><span>Notas</span><strong>{selected.notes}</strong></p>}
              </div>
              <div className="detail-actions">
                <button type="button" onClick={() => setEditing(selected)}><PencilSimple size={18} /> Editar</button>
                <button type="button" onClick={() => onToggleSupplier(selected.id, selected.active === false)}>{selected.active === false ? "Activar" : "Inactivar"}</button>
              </div>
              <div className="movement-history">
                <strong>Compras relacionadas</strong>
                {related.length === 0 ? <span>Todavía no hay compras registradas</span> : related.slice(0, 8).map((purchase) => (
                  <div key={purchase.id}><span>{purchase.date} · {purchase.status}</span><strong>{supplierDisplayName(purchase, suppliers)}</strong><small>{money.format(purchase.total || 0)}</small></div>
                ))}
              </div>
            </>
          )}
        </aside>
      </div>
      {editing && <SupplierFormModal suppliers={suppliers} supplier={editing.id ? editing : null} onClose={() => setEditing(null)} onSave={async (supplier) => { const saved = await onSaveSupplier(supplier); setSelectedId(saved.id); setEditing(null); }} />}
    </section>
  );
}

function newPurchase(owner) {
  const today = new Date().toISOString().slice(0, 10);
  return { id: `purchase-${Date.now()}`, status: "draft", supplier: "", supplierId: "", supplierNameSnapshot: "", date: today, docType: "invoice_a", point: "", number: "", externalReference: "", otherDescription: "", owner, note: "", declaredTotal: "", items: [] };
}

function purchaseHasUnsavedChanges(purchase) {
  if (!purchase || purchase.status !== "draft") return false;
  return Boolean(
    purchase.supplierId ||
    purchase.supplier ||
    purchase.supplierNameSnapshot ||
    purchase.point ||
    purchase.number ||
    purchase.externalReference ||
    purchase.otherDescription ||
    purchase.note ||
    purchase.declaredTotal ||
    purchase.items?.length,
  );
}

function SupplierPicker({ suppliers, draft, disabled, guided, onSelect, onCreate }) {
  const [query, setQuery] = useState(() => draft.supplierNameSnapshot || draft.supplier || "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const results = useMemo(() => findSuppliers(suppliers, query, 8, { includeInactive: false }), [suppliers, query]);

  useEffect(() => {
    setQuery(draft.supplierNameSnapshot || draft.supplier || "");
  }, [draft.supplierId, draft.supplierNameSnapshot, draft.supplier]);

  const choose = (supplier) => {
    onSelect(supplier);
    setQuery(supplier.name);
    setOpen(false);
    setActive(0);
  };

  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!open || !results.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(results.length - 1, current + 1));
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
    }
    if (event.key === "Enter") {
      event.preventDefault();
      choose(results[active]);
    }
  };

  if (disabled) {
    return (
      <label className="supplier-picker-field"><span>Proveedor *</span><input value={draft.supplierNameSnapshot || draft.supplier || ""} readOnly /></label>
    );
  }

  return (
    <label className={`supplier-picker-field ${guided ? "guided-field" : ""}`}>
      <span>Proveedor *</span>
      <div className="supplier-picker">
        <input value={query} onFocus={() => setOpen(true)} onKeyDown={onKeyDown} onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(0); }} placeholder="Buscar proveedor activo" />
        <button type="button" onClick={onCreate}>Nuevo proveedor</button>
        {open && (
          <div className="inline-results supplier-results" role="listbox">
            {results.length === 0 ? <div className="no-results">No hay proveedores activos.</div> : results.map((supplier, index) => (
              <button className={index === active ? "active" : ""} type="button" key={supplier.id} onMouseDown={(event) => { event.preventDefault(); choose(supplier); }}>
                <strong>{supplier.name}</strong>
                <span>{[supplier.cuit && `CUIT ${supplier.cuit}`, supplier.phone, supplier.contactName].filter(Boolean).join(" · ") || "Sin datos secundarios"}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </label>
  );
}

function PurchasesView({ products, purchases, setPurchases, onConfirmPurchase, onLoadPurchase, onCreateProduct, activeOwner, suppliers, onCreateSupplier }) {
  const [currentId, setCurrentId] = useState(() => purchases.find((purchase) => purchase.status === "draft")?.id ?? null);
  const [draft, setDraft] = useState(() => purchases.find((purchase) => purchase.id === currentId) ?? newPurchase(activeOwner));
  const [viewMode, setViewMode] = useState(() => currentId ? "form" : "list");
  const [lastConfirmedId, setLastConfirmedId] = useState(null);
  const [query, setQuery] = useState("");
  const [resultsOpen, setResultsOpen] = useState(false);
  const [activeResult, setActiveResult] = useState(0);
  const [line, setLine] = useState({ productId: "", qty: "", cost: "", discount: "", gainPercent: "", note: "" });
  const [error, setError] = useState("");
  const [processing, setProcessing] = useState(false);
  const [pendingDiscard, setPendingDiscard] = useState(null);
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [creatingSupplier, setCreatingSupplier] = useState(false);
  const productSearchRef = useRef(null);
  const qtyRef = useRef(null);
  const costRef = useRef(null);
  const results = useMemo(() => findProducts(products.filter((product) => product.unitType !== "variable"), query, 6, { includeInactive: false }), [products, query]);
  const confirmed = purchases.filter((purchase) => purchase.status === "confirmed").slice(0, 20);
  const drafts = purchases.filter((purchase) => purchase.status === "draft");
  const total = (draft.items ?? []).reduce((sum, item) => sum + item.qty * item.cost - (item.discount || 0), 0);
  const selectedProduct = products.find((product) => product.id === line.productId);
  const lineGainPercent = parseGainPercentValue(line.gainPercent);
  const lineQty = parseQuantityValue(line.qty, selectedProduct?.unitType ?? "unit");
  const lineCost = parseMoneyValue(line.cost);
  const lineDiscount = parseMoneyValue(line.discount) ?? 0;
  const lineEffectiveTotal = lineQty && lineCost != null ? Math.max(0, lineQty * lineCost - lineDiscount) : null;
  const lineEffectiveCost = lineQty && lineEffectiveTotal != null ? lineEffectiveTotal / lineQty : null;
  const lineNewSalePrice = calculateSalePriceFromCostAndGain(lineEffectiveCost, lineGainPercent);
  const selectedSupplierName = supplierDisplayName(draft, suppliers);
  const guidedField = !selectedSupplierName.trim() ? "supplier" : !draft.date ? "date" : !line.productId ? "product" : !parseQuantityValue(line.qty, selectedProduct?.unitType ?? "unit") ? "qty" : parseMoneyValue(line.cost) == null ? "cost" : "add";

  useEffect(() => {
    const onBeforeUnload = (event) => {
      if (!purchaseHasUnsavedChanges(draft)) return;
      event.preventDefault();
      event.returnValue = "Hay una compra sin confirmar. Si salís ahora, perderás los datos cargados.";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [draft]);

  const persistDraft = (next) => {
    setDraft(next);
    setPurchases((current) => {
      const exists = current.some((purchase) => purchase.id === next.id);
      if (!exists && !purchaseHasUnsavedChanges(next)) return current;
      return exists ? current.map((purchase) => purchase.id === next.id ? next : purchase) : [next, ...current];
    });
  };
  const setHeader = (key, value) => persistDraft({ ...draft, [key]: value });
  const selectSupplier = (supplier) => persistDraft({ ...draft, supplierId: supplier.id, supplier: supplier.name, supplierNameSnapshot: supplier.name });
  const discardOrRun = (action) => {
    if (purchaseHasUnsavedChanges(draft)) {
      setPendingDiscard(() => action);
      return;
    }
    action();
  };
  const loadDraft = async (purchase) => {
    const loaded = purchase.status === "confirmed" && onLoadPurchase ? await onLoadPurchase(purchase.id) : purchase;
    setCurrentId(loaded.id);
    setDraft({ ...loaded, items: loaded.items ?? [] });
    setViewMode(loaded.status === "confirmed" ? "detail" : "form");
    setError("");
  };
  const resetLineEntry = () => {
    setLine({ productId: "", qty: "", cost: "", discount: "", gainPercent: "", note: "" });
    setQuery("");
    setResultsOpen(false);
    setActiveResult(0);
  };
  const startNew = () => discardOrRun(() => {
    const next = newPurchase(activeOwner);
    setCurrentId(next.id);
    setDraft(next);
    setViewMode("form");
    setError("");
    resetLineEntry();
    setTimeout(() => productSearchRef.current?.focus(), 0);
  });
  const requestLoadDraft = (purchase) => discardOrRun(() => { loadDraft(purchase); });
  const viewConfirmedPurchase = async () => {
    const id = lastConfirmedId ?? draft.id;
    const loaded = id && onLoadPurchase ? await onLoadPurchase(id) : draft;
    setCurrentId(loaded.id);
    setDraft({ ...loaded, items: loaded.items ?? [] });
    setViewMode("detail");
    setError("");
    resetLineEntry();
  };
  const backToPurchaseList = () => {
    setCurrentId(null);
    setDraft(newPurchase(activeOwner));
    setViewMode("list");
    setError("");
    resetLineEntry();
  };
  const selectProduct = (product) => {
    setLine((current) => ({ ...current, productId: product.id, cost: product.lastPurchaseCost ?? product.averageCost ?? "", gainPercent: product.gainPercent ?? "" }));
    setQuery(product.name);
    setResultsOpen(false);
    setActiveResult(0);
    setError("");
    setTimeout(() => qtyRef.current?.focus(), 0);
  };
  const onProductSearchKeyDown = (event) => {
    if (event.key === "Escape") {
      setResultsOpen(false);
      return;
    }
    if (!resultsOpen || !query || !results.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveResult((current) => Math.min(results.length - 1, current + 1));
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveResult((current) => Math.max(0, current - 1));
    }
    if (event.key === "Enter" && results[activeResult]) {
      event.preventDefault();
      selectProduct(results[activeResult]);
    }
  };
  const addItem = (event) => {
    event.preventDefault();
    const product = products.find((item) => item.id === line.productId);
    if (!product) return setError("Elegí un producto.");
    const qty = parseQuantityValue(line.qty, product.unitType);
    const cost = parseMoneyValue(line.cost);
    const discount = parseMoneyValue(line.discount) ?? 0;
    if (!qty) return setError("La cantidad debe ser mayor que cero.");
    if (cost == null) return setError("El costo no puede ser negativo.");
    const gross = qty * cost;
    if (discount > gross) return setError("El descuento no puede superar el subtotal del ítem.");
    const gainPercent = parseGainPercentValue(line.gainPercent);
    if (product.unitType !== "variable" && gainPercent == null) return setError("Completá Ganancia sobre costo (%).");
    const items = upsertPurchaseItem(draft.items ?? [], product, { qty, cost, discount, gainPercent, note: line.note });
    persistDraft({ ...draft, items });
    setLine({ productId: "", qty: "", cost: "", discount: "", gainPercent: "", note: "" });
    setQuery("");
    setResultsOpen(false);
    setError("");
    setTimeout(() => productSearchRef.current?.focus(), 0);
  };
  const updateDraftItem = (itemId, patch) => {
    const items = updatePurchaseItem(draft.items ?? [], itemId, patch);
    persistDraft({ ...draft, items });
  };
  const removeDraftItem = (itemId) => persistDraft({ ...draft, items: removePurchaseItem(draft.items ?? [], itemId) });
  const confirm = async () => {
    if (draft.status === "confirmed") return;
    if (!selectedSupplierName.trim()) return setError("Elegí proveedor.");
    if (!(draft.items ?? []).length) return setError("Agregá al menos un producto.");
    const invalid = (draft.items ?? []).find((item) => !parseQuantityValue(item.qty, item.unitType) || item.cost < 0 || (item.discount || 0) > item.qty * item.cost || (item.unitType !== "variable" && parseGainPercentValue(item.gainPercent) == null));
    if (invalid) return setError("Revisá cantidades y costos.");
    let normalized;
    try {
      normalized = normalizePurchaseDocument(draft);
    } catch (error) {
      return setError(userFacingErrorMessage(error, "Revisá los datos del comprobante."));
    }
    setProcessing(true);
    setError("");
    try {
      const confirmedDraft = {
        ...draft,
        ...normalized,
        idempotencyKey: draft.idempotencyKey || `${draft.id}-confirm`,
        supplier: selectedSupplierName,
        supplierNameSnapshot: selectedSupplierName,
        status: "confirmed",
        total,
      };
      const saved = await onConfirmPurchase(confirmedDraft, total);
      setDraft({ ...saved, items: saved.items ?? [] });
      setCurrentId(saved.id);
      setLastConfirmedId(saved.id);
      setViewMode("success");
      setError("");
    } catch (error) {
      setError(userFacingErrorMessage(error, "No pudimos confirmar la compra."));
    } finally {
      setProcessing(false);
    }
  };

  return (
    <section className="products-view">
      <header className="products-header"><div><h1>COMPRAS</h1><span>Facturas manuales, borradores y compras confirmadas</span></div><button className="primary-small" type="button" onClick={startNew}><Plus size={18} /> Nueva compra</button></header>
      <div className="purchase-layout">
        <aside className="purchase-side">
          <strong>Borradores</strong>
          {drafts.length === 0 ? <span>No hay borradores.</span> : drafts.map((purchase) => <button type="button" key={purchase.id} onClick={() => requestLoadDraft(purchase)}>{supplierDisplayName(purchase, suppliers) || "Sin proveedor"}<small>{purchase.items?.length ?? 0} ítems</small></button>)}
          <strong>Confirmadas</strong>
          {confirmed.length === 0 ? <span>No hay compras confirmadas.</span> : confirmed.map((purchase) => <button type="button" key={purchase.id} onClick={() => requestLoadDraft(purchase)}>{supplierDisplayName(purchase, suppliers)}<small>{purchaseDocumentDisplay(purchase) || purchase.date}</small></button>)}
        </aside>
        <main className="purchase-main">
          {viewMode === "list" ? (
            <div className="empty-panel">
              <strong>Seleccioná una compra o creá una nueva</strong>
              <span>Las compras confirmadas se abren en modo lectura. Los borradores reales aparecen en el panel lateral.</span>
            </div>
          ) : (
            <>
          <div className="editor-grid">
            <SupplierPicker suppliers={suppliers} draft={draft} disabled={draft.status === "confirmed"} guided={guidedField === "supplier" && draft.status === "draft"} onSelect={selectSupplier} onCreate={() => setCreatingSupplier(true)} />
            <label className={guidedField === "date" && draft.status === "draft" ? "guided-field" : ""}><span>Fecha</span><input type="date" value={draft.date} readOnly={draft.status === "confirmed"} onChange={(event) => setHeader("date", event.target.value)} /></label>
            <label><span>Tipo</span><select value={draft.documentTypeCode ?? draft.docType} disabled={draft.status === "confirmed"} onChange={(event) => setHeader("docType", event.target.value)}>{PURCHASE_DOCUMENT_TYPES.map((type) => <option key={type.code} value={type.code}>{type.label}</option>)}</select></label>
            <label><span>Comprobante</span><input value={draft.status === "confirmed" ? purchaseDocumentDisplay(draft) : `${draft.point}${draft.point && draft.number ? "-" : ""}${draft.number}`} readOnly onChange={() => {}} /></label>
            {(draft.docType ?? draft.documentTypeCode) === "other" ? (
              <label className={guidedField === "date" && draft.status === "draft" ? "guided-field" : ""}><span>Descripción</span><input value={draft.otherDescription ?? ""} readOnly={draft.status === "confirmed"} onChange={(event) => setHeader("otherDescription", event.target.value)} /></label>
            ) : (draft.docType ?? draft.documentTypeCode) === "delivery_note" ? (
              <label><span>Referencia externa</span><input value={draft.externalReference ?? ""} readOnly={draft.status === "confirmed"} onChange={(event) => setHeader("externalReference", event.target.value)} /></label>
            ) : (
              <>
                <label><span>Punto de venta</span><input value={draft.point} readOnly={draft.status === "confirmed"} onChange={(event) => setHeader("point", event.target.value)} /></label>
                <label><span>Número</span><input value={draft.number} readOnly={draft.status === "confirmed"} onChange={(event) => setHeader("number", event.target.value)} /></label>
              </>
            )}
            <label><span>Dueño</span><select value={draft.owner} disabled={draft.status === "confirmed"} onChange={(event) => setHeader("owner", event.target.value)}>{owners.map((owner) => <option key={owner}>{owner}</option>)}</select></label>
            <label><span>Total declarado</span><input value={draft.declaredTotal} readOnly={draft.status === "confirmed"} onChange={(event) => setHeader("declaredTotal", event.target.value)} /></label>
          </div>
          {draft.status === "draft" && (
            <form className="purchase-line" onSubmit={addItem}>
              <div className={`products-search purchase-search ${guidedField === "product" ? "guided-field" : ""}`}><Barcode size={20} /><input ref={productSearchRef} value={query} onFocus={() => setResultsOpen(Boolean(query))} onKeyDown={onProductSearchKeyDown} onChange={(event) => { setQuery(event.target.value); setLine((current) => ({ ...current, productId: "" })); setResultsOpen(true); setActiveResult(0); }} placeholder="Buscar producto para agregar" /></div>
              {resultsOpen && query && (
                <div className="inline-results" role="listbox">
                  {results.length === 0 ? <div className="no-results">No hay coincidencias.</div> : results.map((product, index) => (
                    <button className={index === activeResult ? "active" : ""} type="button" key={product.id} onMouseDown={(event) => { event.preventDefault(); selectProduct(product); }}>
                      <strong>{product.name}</strong>
                      <span>Código {product.internalCode} · {unitLabels[product.unitType]} · Stock: {stockLabel(product)}</span>
                      <small>{product.lastPurchaseCost ? `Último costo ${money.format(product.lastPurchaseCost)}` : product.averageCost ? `Costo promedio ${money.format(product.averageCost)}` : "Sin costo actual"}</small>
                    </button>
                  ))}
                </div>
              )}
              <button type="button" onClick={() => setCreatingProduct(true)}>Crear producto</button>
              <label className={`purchase-line-field ${guidedField === "qty" ? "guided-field" : ""}`}><span>{selectedProduct?.unitType === "kg" ? "Cantidad kg" : "Cantidad"}</span><input ref={qtyRef} value={line.qty} onChange={(event) => setLine((current) => ({ ...current, qty: event.target.value }))} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); costRef.current?.focus(); } }} /></label>
              <label className={`purchase-line-field ${guidedField === "cost" ? "guided-field" : ""}`}><span>Costo unitario</span><input ref={costRef} value={line.cost} onChange={(event) => setLine((current) => ({ ...current, cost: event.target.value }))} /></label>
              <label className="purchase-line-field"><span>Descuento</span><input value={line.discount} onChange={(event) => setLine((current) => ({ ...current, discount: event.target.value }))} /></label>
              <label className="purchase-line-field"><span>Ganancia %</span><input value={line.gainPercent} onChange={(event) => setLine((current) => ({ ...current, gainPercent: event.target.value }))} /></label>
              <label className="purchase-line-field"><span>Nota</span><input value={line.note} onChange={(event) => setLine((current) => ({ ...current, note: event.target.value }))} /></label>
              <button className={guidedField === "add" ? "guided-button" : ""} type="submit">Agregar ítem</button>
              {selectedProduct && <div className="purchase-price-preview"><span>Precio actual: {selectedProduct.salePrice == null ? "pendiente" : money.format(selectedProduct.salePrice)}</span><strong>Nuevo precio: {lineNewSalePrice == null ? "sin datos" : money.format(lineNewSalePrice)}</strong><small>Costo efectivo: {lineEffectiveCost == null ? "sin datos" : money.format(lineEffectiveCost)}</small></div>}
            </form>
          )}
          {error && <p className="allocation-warning">{error}</p>}
          <div className="purchase-items">
            <div className={`products-row table-head ${draft.status === "draft" ? "purchase-item-row" : ""}`}>
              <span>Código</span><span>Producto</span><span>Cant.</span><span>Costo</span><span>Subtotal</span>
              {draft.status === "draft" && <><span>Desc.</span><span>Ganancia</span><span>Nuevo precio</span><span>Nota</span><span>Acción</span></>}
            </div>
            {(draft.items ?? []).map((item) => {
              const product = products.find((entry) => entry.id === item.productId);
              return (
                <div className={`products-row ${draft.status === "draft" ? "purchase-item-row" : ""}`} key={item.id}>
                  <span>{product?.internalCode}</span>
                  <strong>{item.productName}</strong>
                  {draft.status === "draft" ? (
                    <>
                      <input value={item.qty} onChange={(event) => { const qty = parseQuantityValue(event.target.value, item.unitType); if (qty) updateDraftItem(item.id, { qty }); }} aria-label={`Cantidad de ${item.productName}`} />
                      <input value={item.cost} onChange={(event) => { const cost = parseMoneyValue(event.target.value); if (cost != null) updateDraftItem(item.id, { cost }); }} aria-label={`Costo de ${item.productName}`} />
                      <span>{money.format(item.qty * item.cost - (item.discount || 0))}</span>
                      <input value={item.discount || ""} onChange={(event) => updateDraftItem(item.id, { discount: parseMoneyValue(event.target.value) ?? 0 })} aria-label={`Descuento de ${item.productName}`} placeholder="Desc." />
                      <input value={item.gainPercent ?? ""} onChange={(event) => { const gainPercent = parseGainPercentValue(event.target.value); updateDraftItem(item.id, { gainPercent: gainPercent ?? "" }); }} aria-label={`Ganancia de ${item.productName}`} placeholder="%" />
                      <span>{money.format(calculateSalePriceFromCostAndGain((item.qty * item.cost - (item.discount || 0)) / item.qty, parseGainPercentValue(item.gainPercent)) ?? 0)}</span>
                      <input value={item.note || ""} onChange={(event) => updateDraftItem(item.id, { note: event.target.value })} aria-label={`Nota de ${item.productName}`} placeholder="Nota" />
                      <button type="button" onClick={() => removeDraftItem(item.id)}>Quitar</button>
                    </>
                  ) : (
                    <>
                      <span>{numberFormat.format(item.qty)} {item.unitType === "kg" ? "kg" : "un"}</span><span>{money.format(item.cost)}</span><span>{money.format(item.effectiveTotal ?? item.qty * item.cost - (item.discount || 0))}</span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <div className="purchase-total"><span>Total</span><strong>{money.format(total)}</strong>{parseMoneyValue(draft.declaredTotal) != null && Math.abs(parseMoneyValue(draft.declaredTotal) - total) > 0.01 && <small>No coincide con el total declarado.</small>}</div>
          {draft.status === "draft" ? <button className="confirm-payment" type="button" onClick={confirm} disabled={processing}>{processing ? "Confirmando..." : "Confirmar compra"}</button> : viewMode === "success" ? (
            <div className="confirmed-purchase-actions">
              <p className="success-note">Compra confirmada correctamente. Actualizamos el stock y los costos de los productos.</p>
              <button type="button" onClick={viewConfirmedPurchase}>Ver compra</button>
              <button type="button" onClick={startNew}>Nueva compra</button>
              <button type="button" onClick={backToPurchaseList}>Volver al listado</button>
            </div>
          ) : (
            <p className="success-note">Compra confirmada. Vista de solo lectura.</p>
          )}
            </>
          )}
        </main>
      </div>
      {creatingProduct && <ProductFormModal products={products} onClose={() => setCreatingProduct(false)} onSave={async (product) => { const saved = await onCreateProduct(product); setLine((current) => ({ ...current, productId: saved.id, cost: saved.lastPurchaseCost ?? saved.averageCost ?? "", gainPercent: saved.gainPercent ?? "" })); setQuery(saved.name); setCreatingProduct(false); }} />}
      {creatingSupplier && <SupplierFormModal suppliers={suppliers} onClose={() => setCreatingSupplier(false)} onSave={async (supplierDraft) => { const saved = await onCreateSupplier(supplierDraft); selectSupplier(saved); setCreatingSupplier(false); }} />}
      {pendingDiscard && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <section className="modal">
            <button className="modal-close" type="button" onClick={() => setPendingDiscard(null)} aria-label="Cerrar"><X size={20} /></button>
            <h2>Compra sin confirmar</h2>
            <p>Hay una compra sin confirmar. Si salís ahora, perderás los datos cargados.</p>
            <div className="modal-actions">
              <button type="button" onClick={() => setPendingDiscard(null)}>Seguir cargando</button>
              <button className="danger-button" type="button" onClick={() => { const action = pendingDiscard; setPendingDiscard(null); action(); }}>Descartar</button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}

function formatFriendlyDate(value) {
  if (!value) return "Todavía no hay copias";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Fecha no disponible";
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  const time = date.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
  return sameDay ? `Hoy a las ${time}` : date.toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" });
}

function BackupStatusView({ diagnostics, loading, error, supportMode, technicalDiagnostics, onRefresh, onBackup, onVerify, onExport, onRestore, onLoadTechnical }) {
  const [backups, setBackups] = useState([]);
  const [selectedBackupId, setSelectedBackupId] = useState("");
  const [restoreStep, setRestoreStep] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [message, setMessage] = useState("");
  const isDesktop = isDesktopRuntime();

  const loadBackups = async () => {
    if (!isDesktop || !window.desktopAPI?.system) return;
    const status = await window.desktopAPI.system.getCustomerBackupStatus();
    setBackups(status.backups ?? []);
    if (!selectedBackupId && status.backups?.[0]) setSelectedBackupId(status.backups[0].id);
  };

  useEffect(() => {
    loadBackups().catch(() => {});
  }, [isDesktop]);

  useEffect(() => {
    if (supportMode) onLoadTechnical();
  }, [supportMode]);

  const runBackup = async () => {
    setMessage("");
    await onBackup();
    await loadBackups();
    setMessage("Copia creada correctamente.");
  };

  const runVerify = async () => {
    setMessage("");
    const result = await onVerify();
    setMessage(`Estado de los datos: ${result.integrity}`);
  };

  const runExport = async () => {
    setMessage("");
    const result = await onExport();
    setMessage(result?.canceled ? "Exportación cancelada." : "Diagnóstico exportado.");
  };

  const selectedBackup = backups.find((backup) => backup.id === selectedBackupId) ?? backups[0] ?? null;

  const runRestore = async () => {
    if (!selectedBackup || restoring) return;
    setRestoring(true);
    setMessage("Restaurando copia...");
    try {
      const result = await onRestore(selectedBackup.id);
      await loadBackups();
      setRestoreStep(null);
      setMessage(result.message || "La copia se restauró correctamente.");
    } catch (restoreError) {
      setMessage(restoreError?.message || "No pudimos restaurar la copia.");
    } finally {
      setRestoring(false);
    }
  };

  if (!isDesktop) {
    return (
      <section className="system-view">
        <header className="products-header">
          <div><h1>COPIAS DE SEGURIDAD</h1><span>Disponible en la aplicación de escritorio.</span></div>
        </header>
      </section>
    );
  }

  return (
    <section className="system-view">
      <header className="products-header">
        <div><h1>COPIAS DE SEGURIDAD</h1><span>Estado de resguardo de tus datos</span></div>
        <button className="primary-small" type="button" onClick={onRefresh} disabled={loading}>Actualizar</button>
      </header>
      {error && <div className="system-alert">{error}</div>}
      {message && <div className="system-note">{message}</div>}
      {!diagnostics ? <div className="empty-panel"><strong>Cargando estado de copias</strong></div> : (
        <div className="system-stack">
          <section className="backup-summary">
            <div><span>Estado general</span><strong>{diagnostics.generalStatus}</strong></div>
            <div><span>Copias automáticas</span><strong>{diagnostics.automaticBackupsStatus}</strong></div>
            <div><span>Última copia</span><strong>{formatFriendlyDate(diagnostics.lastBackupAt)}</strong></div>
            <div><span>Estado de los datos</span><strong>{diagnostics.dataStatus}</strong></div>
          </section>

          <section className="system-card customer-card">
            <h2>Copias disponibles</h2>
            <p><span>Tenés copias disponibles</span><strong>{diagnostics.backupCount}</strong></p>
            <p><span>Espacio usado</span><strong>{diagnostics.backupTotalSizeLabel}</strong></p>
            <p><span>Último resultado</span><strong>{diagnostics.lastBackupResult}</strong></p>
            <div className="system-actions">
              <button type="button" onClick={runBackup}>Crear copia ahora</button>
              <button type="button" onClick={loadBackups}>Ver copias</button>
              <button type="button" onClick={runVerify}>Revisar datos</button>
              <button type="button" onClick={runExport}>Exportar diagnóstico</button>
              {diagnostics.restoreAvailable && <button type="button" onClick={() => setRestoreStep("choose")}>Restaurar una copia</button>}
            </div>
          </section>

          <section className="system-card customer-card">
            <h2>Listado de copias</h2>
            {backups.length === 0 ? <span className="empty-inline">Todavía no hay copias disponibles.</span> : backups.map((backup) => (
              <button className={`backup-row ${backup.id === selectedBackupId ? "selected" : ""}`} type="button" key={backup.id} onClick={() => setSelectedBackupId(backup.id)}>
                <span><strong>{backup.type}</strong><small>{formatFriendlyDate(backup.createdAt)}</small></span>
                <em>{backup.sizeLabel}</em>
              </button>
            ))}
          </section>

          {supportMode && (
            <section className="system-card technical-card">
              <h2>Diagnóstico técnico</h2>
              {!technicalDiagnostics ? <span className="empty-inline">Cargando información técnica.</span> : (
                <>
                  <p><span>Electron</span><strong>{technicalDiagnostics.electron}</strong></p>
                  <p><span>Node</span><strong>{technicalDiagnostics.node}</strong></p>
                  <p><span>SQLite</span><strong>{technicalDiagnostics.sqlite || "node:sqlite"}</strong></p>
                  <p><span>Esquema</span><strong>{technicalDiagnostics.database.schemaVersion}</strong></p>
                  <p><span>Integridad</span><strong>{technicalDiagnostics.database.integrity}</strong></p>
                  <p><span>Productos</span><strong>{technicalDiagnostics.counts.products}</strong></p>
                  <p><span>Proveedores</span><strong>{technicalDiagnostics.counts.suppliers}</strong></p>
                  <p><span>Ventas</span><strong>{technicalDiagnostics.counts.sales}</strong></p>
                  <p><span>Compras</span><strong>{technicalDiagnostics.counts.purchases}</strong></p>
                  <p><span>Migración</span><strong>{technicalDiagnostics.migration.status}</strong></p>
                  <small>{technicalDiagnostics.database.path}</small>
                  <small>{technicalDiagnostics.backups.backupDir}</small>
                  {technicalDiagnostics.lastError && <small>{technicalDiagnostics.lastError}</small>}
                </>
              )}
            </section>
          )}
        </div>
      )}
      {restoreStep && selectedBackup && (
        <div className="modal-backdrop" role="presentation">
          <section className="delete-modal restore-modal" role="dialog" aria-modal="true" aria-labelledby="restore-title">
            <div className="modal-header">
              <div><span className="eyebrow">Copias de seguridad</span><h2 id="restore-title">Restaurar una copia</h2></div>
              {!restoring && <button className="icon-button" type="button" onClick={() => setRestoreStep(null)} aria-label="Cerrar"><X size={22} /></button>}
            </div>
            <div className="restore-details">
              <p><span>Tipo</span><strong>{selectedBackup.type}</strong></p>
              <p><span>Fecha</span><strong>{formatFriendlyDate(selectedBackup.createdAt)}</strong></p>
              <p><span>Tamaño</span><strong>{selectedBackup.sizeLabel}</strong></p>
              <p><span>Estado</span><strong>{selectedBackup.status}</strong></p>
            </div>
            {restoreStep === "choose" ? (
              <>
                <p>Los datos volverán al estado que tenían el {formatFriendlyDate(selectedBackup.createdAt)}. Antes de continuar crearemos una copia de tus datos actuales.</p>
                <div className="modal-actions">
                  <button type="button" onClick={() => setRestoreStep(null)}>Cancelar</button>
                  <button className="confirm-payment" type="button" onClick={() => setRestoreStep("confirm")}>Continuar</button>
                </div>
              </>
            ) : (
              <>
                <p>La restauración reemplaza la base completa guardada en esa copia.</p>
                <div className="modal-actions">
                  <button type="button" onClick={() => setRestoreStep("choose")} disabled={restoring}>Volver</button>
                  <button className="confirm-payment" type="button" onClick={runRestore} disabled={restoring}>{restoring ? "Restaurando..." : "Restaurar copia"}</button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </section>
  );
}

export function App() {
  const isTemporaryTestMode = window.desktopAPI?.runtime?.isTemporaryTestMode === true;
  const [activeView, setActiveView] = useState("cashier");
  const [masterDataSource] = useState(() => createMasterDataSource());
  const [masterDataLoading, setMasterDataLoading] = useState(() => isDesktopRuntime());
  const [masterDataError, setMasterDataError] = useState("");
  const [systemDiagnostics, setSystemDiagnostics] = useState(null);
  const [technicalDiagnostics, setTechnicalDiagnostics] = useState(null);
  const [products, setProducts] = useState(() => isDesktopRuntime() ? [] : loadInventory());
  const [movements, setMovements] = useState(() => isDesktopRuntime() ? [] : loadMovements());
  const [purchases, setPurchases] = useState(() => isDesktopRuntime() ? [] : loadPurchases());
  const [suppliers, setSuppliers] = useState(() => isDesktopRuntime() ? [] : loadSuppliers());
  const [selectedProductId, setSelectedProductId] = useState(null);
  const [sales, setSales] = useState(() => createInitialSales(isTemporaryTestMode));
  const [activeSaleId, setActiveSaleId] = useState(() => createInitialActiveSaleId(isTemporaryTestMode));
  const [activeOwner, setActiveOwner] = useState("Fede");
  const [search, setSearch] = useState("");
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [pendingProduct, setPendingProduct] = useState(null);
  const [notice, setNotice] = useState("");
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentDraft, setPaymentDraft] = useState(defaultPaymentDraft);
  const [pendingPayment, setPendingPayment] = useState(null);
  const [fiscalChoiceOpen, setFiscalChoiceOpen] = useState(false);
  const [fiscalProcessing, setFiscalProcessing] = useState(false);
  const [fiscalError, setFiscalError] = useState("");
  const [fiscalInvoiceOpen, setFiscalInvoiceOpen] = useState(false);
  const [fiscalCheckoutId, setFiscalCheckoutId] = useState(null);
  const [fiscalHistoryOpen, setFiscalHistoryOpen] = useState(false);
  const processedSaleTransactions = useRef(new Set());
  const stockAdjustmentOperation = useRef(null);
  const stockRecoveryAttempted = useRef(false);
  const [stockRecovery, setStockRecovery] = useState(() => ({ blocked: isDesktopRuntime() && !isTemporaryTestMode, saving: false, error: "" }));
  const [receipt, setReceipt] = useState(null);
  const [deleteCandidate, setDeleteCandidate] = useState(null);
  const [stockWarning, setStockWarning] = useState(null);
  const inputRef = useRef(null);

  const activeSale = sales.find((sale) => sale.id === activeSaleId) ?? sales[0];
  const subtotal = activeSale ? saleTotal(activeSale) : 0;
  const ownerCounts = useMemo(() => Object.fromEntries(owners.map((owner) => [owner, sales.filter((sale) => sale.owner === owner).length])), [sales]);
  const suggestions = useMemo(() => findProducts(products, search, 8), [products, search]);

  useEffect(() => {
    if (!isDesktopRuntime()) saveInventory(products);
  }, [products]);
  useEffect(() => {
    if (!isDesktopRuntime()) saveMovements(movements);
  }, [movements]);
  useEffect(() => {
    if (!isDesktopRuntime()) savePurchases(purchases);
  }, [purchases]);
  useEffect(() => {
    if (!isDesktopRuntime()) saveSuppliers(suppliers);
  }, [suppliers]);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let cancelled = false;
    const bootstrap = async () => {
      setMasterDataLoading(true);
      setMasterDataError("");
      try {
        const result = await masterDataSource.bootstrap();
        if (cancelled) return;
        setProducts(result.products);
        setSuppliers(result.suppliers);
        setPurchases(result.purchases ?? []);
        setMovements(result.movements ?? []);
        setSystemDiagnostics(result.diagnostics);
        setNotice("Catálogo cargado desde SQLite");
      } catch (error) {
        if (!cancelled) setMasterDataError(userFacingErrorMessage(error, "No pudimos cargar Productos y Proveedores desde SQLite."));
      } finally {
        if (!cancelled) setMasterDataLoading(false);
      }
    };
    bootstrap();
    return () => { cancelled = true; };
  }, [masterDataSource]);

  useEffect(() => {
    if (activeView === "cashier") inputRef.current?.focus();
  }, [activeSaleId, activeView, pendingProduct]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (activeView !== "cashier" || paymentOpen || fiscalChoiceOpen || fiscalHistoryOpen || receipt || deleteCandidate || pendingProduct || stockWarning) return;
      if (event.key === "F2") { event.preventDefault(); saveAndOpenSale(); }
      if (event.key === "F3") { event.preventDefault(); document.querySelector(".open-sales")?.scrollIntoView({ behavior: "smooth" }); }
      if (event.key === "F4") { event.preventDefault(); requestPayment(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const updateItems = (updater) => {
    setSales((current) => current.map((sale) => sale.id === activeSaleId ? { ...sale, items: updater(sale.items) } : sale));
  };

  const selectOwner = (owner) => {
    setActiveOwner(owner);
    const latest = sales.find((sale) => sale.owner === owner);
    if (latest) setActiveSaleId(latest.id);
    else createSale(owner);
  };

  const createSale = (owner = activeOwner) => {
    const nextId = Math.max(0, ...sales.map((sale) => sale.id)) + 1;
    const sale = createBlankSale(nextId, owner);
    setSales((current) => [sale, ...current]);
    setActiveOwner(owner);
    setActiveSaleId(nextId);
    setNotice(`Venta ${saleNumber(sale)} creada`);
  };

  const saveAndOpenSale = () => {
    const saved = activeSale;
    createSale(saved.owner);
    setNotice(`Venta ${saleNumber(saved)} guardada; nueva venta abierta`);
  };

  const selectSale = (sale) => {
    setActiveSaleId(sale.id);
    setActiveOwner(sale.owner);
    setNotice(`Venta ${saleNumber(sale)} recuperada`);
  };

  const updateSaleReference = (value) => {
    setSales((current) => current.map((sale) => sale.id === activeSaleId ? { ...sale, customer: value.slice(0, 32) } : sale));
  };

  const deleteSale = (saleToDelete) => {
    setDeleteCandidate(null);
    setPaymentOpen(false);
    setSales((current) => {
      const remaining = current.filter((sale) => sale.id !== saleToDelete.id);
      if (saleToDelete.id !== activeSaleId) {
        setNotice(`Venta ${saleNumber(saleToDelete)} eliminada`);
        return remaining;
      }
      const replacement = remaining.find((sale) => sale.owner === saleToDelete.owner) ?? remaining[0];
      if (replacement) {
        setActiveSaleId(replacement.id);
        setActiveOwner(replacement.owner);
        setNotice(`Venta ${saleNumber(saleToDelete)} eliminada`);
        return remaining;
      }
      const nextSale = createBlankSale(Math.max(0, ...current.map((sale) => sale.id)) + 1, saleToDelete.owner);
      setActiveSaleId(nextSale.id);
      setActiveOwner(nextSale.owner);
      setNotice(`Venta ${saleNumber(saleToDelete)} eliminada; se creó ${saleNumber(nextSale)}`);
      return [nextSale];
    });
  };

  const requestDeleteSale = (sale, event) => {
    event.stopPropagation();
    if (sale.items.length) {
      setDeleteCandidate(sale);
      return;
    }
    deleteSale(sale);
  };

  const productToItem = (product, qty, price) => ({
    id: `${product.id}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    productId: product.id,
    code: product.internalCode,
    name: product.name,
    detail: product.barcode || `Código interno ${product.internalCode}`,
    qty,
    unit: product.unitType === "kg" ? "kg" : product.unitType === "variable" ? "$" : "un",
    unitType: product.unitType,
    unitPrice: price,
    controlsStock: product.controlsStock,
  });

  const addProductToSale = (product, qty, price) => {
    if (product.unitType === "unit") {
      updateItems((items) => {
        const existing = items.find((item) => item.productId === product.id && item.unitType === "unit" && item.unitPrice === price);
        if (existing) return items.map((item) => item === existing ? { ...item, qty: item.qty + qty } : item);
        return [...items, productToItem(product, qty, price)];
      });
    } else {
      updateItems((items) => [...items, productToItem(product, qty, price)]);
    }
    setSearch("");
    setPendingProduct(null);
    setNotice(`${product.name} agregado`);
  };

  const chooseProduct = (product, mode = "manual") => {
    if (!activeSale) return;
    if (product.unitType === "unit" && product.salePrice != null) {
      addProductToSale(product, 1, product.salePrice);
      return;
    }
    setPendingProduct({ product, mode });
  };

  const submitSearch = (event) => {
    event.preventDefault();
    const code = search.trim();
    if (!code || !activeSale) return;
    const scaleItem = decodeScaleLabel(code);
    if (scaleItem) {
      updateItems((items) => [...items, scaleItem]);
      setSearch("");
      setNotice(`${scaleItem.name} agregado`);
      return;
    }
    const exact = products.find((product) => product.internalCode === code || (product.barcode && product.barcode === code));
    if (exact) {
      chooseProduct(exact, "scan");
      return;
    }
    if (suggestions[activeSuggestion]) {
      chooseProduct(suggestions[activeSuggestion], "manual");
      return;
    }
    setNotice(`No encontramos ${code}`);
  };

  const onSearchKeyDown = (event) => {
    if (!suggestions.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveSuggestion((current) => Math.min(suggestions.length - 1, current + 1));
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveSuggestion((current) => Math.max(0, current - 1));
    }
  };

  const updateItemQty = (itemId, value) => {
    updateItems((items) => items.flatMap((item) => {
      if (item.id !== itemId) return [item];
      const qty = parseQuantityValue(value, item.unitType === "kg" ? "kg" : "unit");
      return qty ? [{ ...item, qty }] : [item];
    }));
  };

  const stepItemQty = (itemId, delta) => {
    updateItems((items) => items.flatMap((item) => {
      if (item.id !== itemId) return [item];
      const next = item.unitType === "kg" ? item.qty + delta : item.qty + delta;
      return next > 0 ? [{ ...item, qty: next }] : [];
    }));
  };

  const removeItem = (itemId) => {
    updateItems((items) => items.filter((item) => item.id !== itemId));
    setNotice("Producto eliminado");
  };

  const stockProblems = () => activeSale.items
    .map((item) => ({ ...item, available: products.find((product) => product.id === item.productId)?.stock ?? Infinity }))
    .filter((item) => item.controlsStock && item.available < item.qty);

  const requestPayment = () => {
    if (!activeSale?.items.length) return;
    const problems = stockProblems();
    if (problems.length) {
      setStockWarning(problems);
      return;
    }
    setPaymentOpen(true);
  };

  const completePayment = (paymentResult) => {
    setPaymentOpen(false);
    setPendingPayment({ ...paymentResult, transactionBaseId: createSaleFinalizationId(activeSale.id, "pending") });
    setFiscalError("");
    setFiscalChoiceOpen(true);
  };

  const applyFinalizedSaleResult = (result) => {
    setProducts(result.products);
    if (result.movements.length) setMovements((current) => [...result.movements, ...current].slice(0, 500));
    setReceipt(result.receipt);
    setSales((current) => current.filter((sale) => sale.id !== activeSale.id));
    setFiscalChoiceOpen(false);
    setPendingPayment(null);
    setPaymentDraft(defaultPaymentDraft);
  };

  const finalizeSaleARCA = async (selectedOption) => {
    if (!activeSale || !pendingPayment || fiscalProcessing) return;
    const key = activeSale.fiscalCheckoutId ?? crypto.randomUUID();
    setSales((current) => current.map((sale) => sale.id === activeSale.id ? { ...sale, fiscalCheckoutId: key } : sale));
    setFiscalCheckoutId(key);
    setFiscalInvoiceOpen(true);
  };

  const finalizeSaleN = async (selectedOption) => {
    if (!activeSale || !pendingPayment || fiscalProcessing) return;
    setFiscalProcessing(true);
    setFiscalError("");
    const transactionId = `${pendingPayment.transactionBaseId}-n`;
    try {
      const transaction = await runSaleSQLiteTransaction({
        transactionId,
        processedTransactions: processedSaleTransactions.current,
        work: async () => buildSaleFinalizationN({
          sale: activeSale,
          products,
          paymentResult: pendingPayment,
          selectedOption,
          transactionId,
          createMovement,
          roundStock,
          numberFormat,
        }),
      });
      if (!transaction.duplicate) applyFinalizedSaleResult(transaction.result);
    } catch (error) {
      setFiscalError(userFacingErrorMessage(error, "No pudimos registrar el cobro. Intentá nuevamente."));
    } finally {
      setFiscalProcessing(false);
    }
  };

  const selectFiscalOption = (selectedOption) => {
    if (selectedOption === FISCAL_OPTION_ARCA_LABEL) return finalizeSaleARCA(selectedOption);
    if (isTemporaryTestMode) return finalizeSaleN(selectedOption);
    return finalizeSaleN(selectedOption);
  };

  const backToPaymentStep = () => {
    if (fiscalProcessing) return;
    setFiscalChoiceOpen(false);
    setPaymentOpen(true);
  };

  const finishReceipt = () => {
    const remaining = sales.filter((sale) => sale.id !== receipt.sale.id);
    setReceipt(null);
    if (remaining.length) {
      setActiveSaleId(remaining[0].id);
      setActiveOwner(remaining[0].owner);
    } else {
      createSale(activeOwner);
    }
    setNotice("Cobro registrado correctamente");
  };

  const onProductChange = async (productId, patch) => {
    const currentProduct = products.find((product) => product.id === productId);
    if (!currentProduct) return;
    const nextProduct = updateProduct(products, productId, patch).find((product) => product.id === productId);
    setProducts((current) => updateProduct(current, productId, patch));
    try {
      const saved = await masterDataSource.saveProduct(nextProduct, products);
      setProducts((current) => updateProduct(current, productId, saved));
      setNotice("Producto actualizado");
    } catch (error) {
      setNotice(userFacingErrorMessage(error, "No pudimos guardar el producto"));
    }
  };

  const onProductSave = async (product, editing) => {
    try {
      const saved = await masterDataSource.saveProduct(product, products);
      setProducts((current) => editing ? updateProduct(current, saved.id, saved) : [saved, ...current]);
      setNotice(editing ? "Producto actualizado" : "Producto creado");
      return saved;
    } catch (error) {
      setNotice(userFacingErrorMessage(error, "No pudimos guardar el producto"));
      return product;
    }
  };

  const onSaveSupplier = async (draft) => {
    try {
      const saved = await masterDataSource.saveSupplier(draft, suppliers);
      setSuppliers((current) => upsertSupplier(current, saved));
      setNotice("Proveedor guardado");
      return saved;
    } catch (error) {
      setNotice(userFacingErrorMessage(error, "No pudimos guardar el proveedor"));
      return draft;
    }
  };

  const onToggleSupplier = async (supplierId, active) => {
    const supplier = suppliers.find((item) => item.id === supplierId);
    if (!supplier) return;
    try {
      const saved = await masterDataSource.setSupplierActive(supplier, active);
      setSuppliers((current) => current.map((item) => item.id === supplierId ? withSupplierSearch(saved) : item));
      setNotice(active ? "Proveedor activado" : "Proveedor inactivado");
    } catch (error) {
      setNotice(userFacingErrorMessage(error, "No pudimos actualizar el proveedor"));
    }
  };

  const onAdjustment = (product, type, qty, reason, owner, recovering = false) => {
    if (isDesktopRuntime() && !isTemporaryTestMode) {
      if (stockRecovery.blocked && !recovering) return Promise.reject(new Error("Recuperá el ajuste pendiente antes de registrar otro."));
      const payload = { productId: product.id, quantity: qty, type, reason, ownerName: owner };
      const key = JSON.stringify(payload);
      const previous = stockAdjustmentOperation.current;
      if (previous?.pending) return Promise.reject(new Error("Esperá a que termine el ajuste en curso."));
      if (previous && previous.key !== key) {
        return Promise.reject(new Error("Reintentá el ajuste original antes de cambiar sus datos."));
      }
      const operation = previous?.key === key ? previous : { id: crypto.randomUUID(), key, uncertain: false };
      operation.pending = true;
      operation.uncertain = true;
      stockAdjustmentOperation.current = operation;
      return (async () => {
        let sent = false;
        try {
          savePendingStockAdjustment({ ...payload, id: operation.id });
          sent = true;
          const result = await window.desktopAPI.repositories.stock.registerAdjustment({ ...payload, id: operation.id });
          if (!result?.ok) {
            operation.uncertain = !["VALIDATION_ERROR", "PRODUCT_NOT_FOUND"].includes(result?.code);
            const message = result?.code === "PRODUCT_NOT_FOUND"
              ? "El producto ya no está disponible. Volvé a seleccionarlo."
              : result?.code === "VALIDATION_ERROR"
                ? "No pudimos registrar el ajuste. Revisá el producto, la cantidad y el motivo."
                : "No pudimos confirmar el ajuste. Intentá nuevamente.";
            throw new Error(message);
          }
          const movement = result.value;
          operation.confirmed = true;
          const persistedProduct = await window.desktopAPI.repositories.products.get(product.id);
          if (persistedProduct?.id !== product.id || typeof persistedProduct.stock !== "number" || !Number.isFinite(persistedProduct.stock)) {
            throw new Error("No pudimos leer el stock actual.");
          }
          setProducts((current) => current.map((item) => item.id === product.id ? { ...item, stock: persistedProduct.stock } : item));
          setMovements((current) => [movement, ...current.filter((item) => item.id !== movement.id)].slice(0, 500));
          clearPendingStockAdjustment();
          stockAdjustmentOperation.current = null;
          setNotice(recovering ? "Ajuste pendiente recuperado" : "Ajuste registrado");
        } catch (error) {
          if (!sent) {
            // Only release a new attempt; an existing operation may already be committed.
            if (!previous) stockAdjustmentOperation.current = null;
            throw new Error("No pudimos conservar el ajuste pendiente. No se envió el ajuste. Intentá nuevamente.");
          }
          if (operation.confirmed) {
            throw new Error("El ajuste fue guardado, pero no se pudo actualizar el stock en pantalla. Recargá los datos.");
          }
          // Transport failures can leave the commit uncertain: retain the same operation id.
          if (error instanceof Error && !operation.uncertain) throw error;
          throw new Error("No pudimos confirmar el ajuste. Intentá nuevamente.");
        } finally {
          operation.pending = false;
        }
      })();
    }
    const config = adjustmentTypes.find((item) => item.key === type);
    const sign = config?.direction === "out" ? -1 : 1;
    let movement = null;
    setProducts((current) => current.map((item) => {
      if (item.id !== product.id) return item;
      const stockBefore = item.stock ?? 0;
      const stockAfter = roundStock(stockBefore + qty * sign);
      movement = createMovement(item, `Ajuste: ${config?.label ?? type}`, qty * sign, `${config?.label ?? "Ajuste"}: ${reason}`, {
        owner,
        reason,
        manual: true,
        stockBefore,
        stockAfter,
        averageCostBefore: item.averageCost,
        averageCostAfter: item.averageCost,
      });
      return { ...item, stock: stockAfter };
    }));
    if (movement) setMovements((current) => [movement, ...current].slice(0, 500));
    setNotice("Ajuste registrado");
  };

  const recoverStockAdjustment = async () => {
    if (!isDesktopRuntime() || isTemporaryTestMode || stockAdjustmentOperation.current?.pending) return;
    setStockRecovery({ blocked: true, saving: true, error: "" });
    try {
      const { payload: saved, discarded } = loadPendingStockAdjustment();
      if (discarded) setNotice("El ajuste pendiente tenía datos inválidos y fue descartado. Revisá el stock antes de registrar otro.");
      if (saved) {
        const { id, productId, quantity, type, reason, ownerName } = saved;
        const payload = { productId, quantity, type, reason, ownerName };
        stockAdjustmentOperation.current = { id, key: JSON.stringify(payload), uncertain: true };
        await onAdjustment({ id: productId }, type, quantity, reason, ownerName, true);
      }
      setStockRecovery({ blocked: false, saving: false, error: "" });
    } catch (error) {
      setStockRecovery({ blocked: true, saving: false, error: userFacingErrorMessage(error, "No pudimos recuperar el ajuste pendiente. Intentá nuevamente.") });
    }
  };

  useEffect(() => {
    if (!isDesktopRuntime() || isTemporaryTestMode || masterDataLoading || masterDataError || stockRecoveryAttempted.current) return;
    stockRecoveryAttempted.current = true;
    void recoverStockAdjustment();
  }, [masterDataLoading, masterDataError, isTemporaryTestMode]);

  const onConfirmPurchase = async (purchase, total) => {
    if (isDesktopRuntime() && masterDataSource.purchases) {
      const result = await masterDataSource.purchases.confirm(purchase);
      const saved = result.purchase;
      const [updatedProducts, updatedPurchases, updatedMovements] = await Promise.all([
        window.desktopAPI.repositories.products.list({ includeInactive: true }),
        masterDataSource.purchases.list({ status: "confirmed", limit: 200 }),
        masterDataSource.stockMovements.list({ limit: 500 }),
      ]);
      setProducts(updatedProducts);
      setPurchases((current) => {
        const drafts = current.filter((item) => item.status === "draft" && item.id !== purchase.id);
        return [...drafts, ...updatedPurchases];
      });
      setMovements(updatedMovements);
      setNotice(result.duplicate ? "Compra ya registrada" : "Compra confirmada");
      return saved;
    }
    if (purchase.status === "confirmed") return purchase;
    const movementsToAdd = [];
    const confirmedAt = new Date().toISOString();
    setProducts((current) => current.map((product) => {
      const line = purchase.items.find((item) => item.productId === product.id);
      if (!line) return product;
      const stockBefore = product.stock ?? 0;
      const averageCostBefore = product.averageCost ?? 0;
      const controlsStock = product.controlsStock !== false && product.unitType !== "variable";
      const stockAfter = controlsStock ? roundStock(stockBefore + line.qty) : product.stock;
      const effectiveTotal = line.qty * line.cost - (line.discount || 0);
      const effectiveUnitCost = roundCost(effectiveTotal / line.qty);
      const averageCostAfter = controlsStock ? calculateWeightedAverage(stockBefore, averageCostBefore, line.qty, effectiveUnitCost) : averageCostBefore;
      const salePriceAfter = product.unitType === "variable" ? product.salePrice : calculateSalePriceFromCostAndGain(effectiveUnitCost, line.gainPercent);
      if (controlsStock) {
        movementsToAdd.push(createMovement(product, "Compra", line.qty, `Compra ${purchase.supplier}: +${numberFormat.format(line.qty)} ${product.unitType === "kg" ? "kg" : "un"} a ${money.format(line.cost)}`, {
          purchaseId: purchase.id,
          owner: purchase.owner,
          stockBefore,
          stockAfter,
          averageCostBefore,
          averageCostAfter,
          reference: [purchase.docType, purchase.point, purchase.number].filter(Boolean).join(" "),
          unitCost: line.cost,
        }));
      }
      return {
        ...product,
        stock: stockAfter,
        averageCost: averageCostAfter,
        lastPurchaseCost: effectiveUnitCost,
        gainPercent: line.gainPercent ?? product.gainPercent ?? null,
        salePrice: salePriceAfter ?? product.salePrice,
        priceAutoUpdatedAt: confirmedAt,
        costPendingReview: false,
      };
    }));
    setMovements((current) => [...movementsToAdd, ...current].slice(0, 500));
    setPurchases((current) => current.map((item) => item.id === purchase.id ? { ...purchase, status: "confirmed", confirmedAt, total } : item));
    setNotice("Compra confirmada");
    return { ...purchase, status: "confirmed", confirmedAt, total };
  };

  const onLoadPurchase = async (id) => {
    if (isDesktopRuntime() && masterDataSource.purchases) {
      return masterDataSource.purchases.getComplete(id);
    }
    return purchases.find((purchase) => purchase.id === id);
  };

  const refreshSystemDiagnostics = async () => {
    if (!masterDataSource.diagnostics) return null;
    setMasterDataError("");
    try {
      const diagnostics = await masterDataSource.diagnostics();
      setSystemDiagnostics(diagnostics);
      return diagnostics;
    } catch (error) {
      setMasterDataError(userFacingErrorMessage(error, "No pudimos actualizar el diagnóstico."));
      return null;
    }
  };

  const loadTechnicalDiagnostics = async () => {
    if (!masterDataSource.technicalDiagnostics || !window.desktopAPI?.runtime?.supportMode) return null;
    try {
      const diagnostics = await masterDataSource.technicalDiagnostics();
      setTechnicalDiagnostics(diagnostics);
      return diagnostics;
    } catch (error) {
      setMasterDataError(userFacingErrorMessage(error, "No pudimos cargar el diagnóstico técnico."));
      return null;
    }
  };

  const createManualBackup = async () => {
    if (!masterDataSource.createBackup) return null;
    const result = await masterDataSource.createBackup("manual");
    await refreshSystemDiagnostics();
    return result;
  };

  const verifySystemIntegrity = async () => {
    if (!masterDataSource.verifyIntegrity) return { integrity: "No disponible" };
    const result = await masterDataSource.verifyIntegrity();
    await refreshSystemDiagnostics();
    return result;
  };

  const exportCustomerDiagnostics = async () => {
    if (!masterDataSource.exportCustomerDiagnostics) return { canceled: true };
    return masterDataSource.exportCustomerDiagnostics();
  };

  const restoreBackup = async (backupId) => {
    if (!masterDataSource.restoreBackup) throw new Error("Restauración no disponible.");
    const result = await masterDataSource.restoreBackup(backupId);
    const refreshed = await masterDataSource.bootstrap();
    setProducts(refreshed.products);
    setSuppliers(refreshed.suppliers);
    setSystemDiagnostics(refreshed.diagnostics);
    return result;
  };

  if (!activeSale) return null;

  return (
    <main className={`app-shell${window.desktopAPI?.runtime?.isIsolatedTestProfile === true ? " isolated-profile-shell" : ""}`}>
      {isTemporaryTestMode && <div className="temporary-mode-banner" role="status">MODO DE PRUEBA — BASE TEMPORAL</div>}
      {window.desktopAPI?.runtime?.isIsolatedTestProfile === true && <div className="isolated-mode-banner" role="status">{window.desktopAPI.runtime.dropsAdjustmentResponse === true ? "Perfil aislado — se perderá una respuesta de ajuste" : "Perfil de prueba aislado — SQLite persistente · efectos externos bloqueados"}</div>}
      <aside className="sidebar" aria-label="Navegación principal">
        <div className="brand-mark"><CashRegister size={30} weight="fill" /><span>Caja</span></div>
        <NavItem icon={CashRegister} label="Caja" active={activeView === "cashier"} onClick={() => setActiveView("cashier")} />
        <NavItem icon={Tag} label="Productos" active={activeView === "products"} onClick={() => setActiveView("products")} />
        <NavItem icon={ShoppingCart} label="Compras" active={activeView === "purchases"} onClick={() => setActiveView("purchases")} />
        <NavItem icon={User} label="Proveedores" active={activeView === "suppliers"} onClick={() => setActiveView("suppliers")} />
        <div className="nav-spacer" />
        <NavItem icon={GearSix} label="Copias de seguridad" active={activeView === "system"} onClick={() => setActiveView("system")} />
      </aside>

      <section className={`workspace ${activeView !== "cashier" ? "products-workspace" : ""}`}>
        {stockRecovery.blocked && !masterDataLoading && !masterDataError && <div className="stock-recovery" role={stockRecovery.error ? "alert" : "status"}>
          <span>{stockRecovery.error || "Recuperando el ajuste de stock pendiente..."}</span>
          {stockRecovery.error && <button type="button" disabled={stockRecovery.saving} onClick={recoverStockAdjustment}>Reintentar recuperación</button>}
        </div>}
        {activeView === "products" ? (
          <ProductsView
            products={products}
            selectedProductId={selectedProductId}
            setSelectedProductId={setSelectedProductId}
            onProductSave={onProductSave}
            onProductChange={onProductChange}
            onAdjustment={onAdjustment}
            movements={movements}
            temporaryTestMode={isTemporaryTestMode}
            stockRecoveryBlocked={stockRecovery.blocked}
          />
        ) : activeView === "purchases" ? (
          <PurchasesView
            products={products}
            purchases={purchases}
            setPurchases={setPurchases}
            onConfirmPurchase={onConfirmPurchase}
            onLoadPurchase={onLoadPurchase}
            onCreateProduct={(product) => onProductSave(product, false)}
            activeOwner={activeOwner}
            suppliers={suppliers}
            onCreateSupplier={onSaveSupplier}
          />
        ) : activeView === "suppliers" ? (
          <SuppliersView
            suppliers={suppliers}
            purchases={purchases}
            onSaveSupplier={onSaveSupplier}
            onToggleSupplier={onToggleSupplier}
          />
        ) : activeView === "system" ? (
          <BackupStatusView
            diagnostics={systemDiagnostics}
            loading={masterDataLoading}
            error={masterDataError}
            supportMode={window.desktopAPI?.runtime?.supportMode === true}
            technicalDiagnostics={technicalDiagnostics}
            onRefresh={refreshSystemDiagnostics}
            onBackup={createManualBackup}
            onVerify={verifySystemIntegrity}
            onExport={exportCustomerDiagnostics}
            onRestore={restoreBackup}
            onLoadTechnical={loadTechnicalDiagnostics}
          />
        ) : (
          <>
            <header className="topbar">
              <h1>CAJA</h1>
              <div className="owner-row" aria-label="Cambiar dueño">
                {owners.map((owner) => <OwnerSwitch key={owner} owner={owner} count={ownerCounts[owner]} selected={activeOwner === owner} onClick={() => selectOwner(owner)} />)}
              </div>
              <div className="date-time"><span>Sábado 15/08/2026</span><strong>10:24</strong></div>
            </header>

            <div className="main-grid">
              <section className="sale-area">
                <div className="search-wrap">
                  <form className="scan-form" onSubmit={submitSearch}>
                    <Barcode size={35} />
                    <input ref={inputRef} value={search} onKeyDown={onSearchKeyDown} onChange={(event) => { setSearch(event.target.value); setActiveSuggestion(0); }} placeholder="Código, barras o nombre del producto" aria-label="Buscar producto por código, barras o nombre" />
                    <span className="key-hint">Enter</span>
                  </form>
                  {search && suggestions.length > 0 && (
                    <div className="suggestions" role="listbox">
                      {suggestions.map((product, index) => (
                        <button className={index === activeSuggestion ? "active" : ""} type="button" key={product.id} onMouseDown={(event) => event.preventDefault()} onClick={() => chooseProduct(product, "manual")}>
                          <strong>{product.name}</strong>
                          <span>{product.salePrice == null ? "Precio pendiente" : money.format(product.salePrice)} · {unitLabels[product.unitType]} · {stockLabel(product)}</span>
                          <small>Código interno {product.internalCode}</small>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <p className="scan-help">Escaneá, ingresá código interno o escribí parte del nombre.</p>

                <div className="ticket-panel">
                  <div className="ticket-heading">
                    <div><strong>VENTA ACTUAL</strong><span>{saleNumber(activeSale)}</span></div>
                    <label className="reference-field">
                      <span>Referencia</span>
                      <input value={activeSale.customer === "Consumidor final" ? "" : activeSale.customer} onChange={(event) => updateSaleReference(event.target.value || "Consumidor final")} placeholder="Cliente, pedido o seña" aria-label="Referencia de la venta" />
                    </label>
                    <span className="autosave"><CheckCircle size={16} weight="fill" /> Guardado</span>
                  </div>
                  <div className="ticket-table" role="table" aria-label="Productos de la venta">
                    <div className="ticket-row table-head" role="row">
                      <span className="ticket-index">#</span><span className="product-cell">Producto</span><span className="qty-controls">Cantidad</span><span className="ticket-values"><span className="ticket-price">Precio</span><span className="ticket-line-total">Importe</span></span><span className="ticket-action-cell" />
                    </div>
                    {activeSale.items.length === 0 ? (
                      <div className="empty-sale"><Package size={42} /><strong>La venta está vacía</strong><span>Buscá el primer producto para comenzar.</span></div>
                    ) : activeSale.items.map((item, index) => (
                      <div className="ticket-row" role="row" key={item.id}>
                        <span className="ticket-index">{index + 1}</span>
                        <span className="product-cell"><strong>{item.name}</strong>{productDetail(item) && <small>{productDetail(item)}</small>}</span>
                        <span className="qty-controls">
                          {item.unitType !== "variable" && <button type="button" onClick={() => stepItemQty(item.id, item.unitType === "kg" ? -0.05 : -1)}>−</button>}
                          {item.unitType === "variable" ? <strong>Importe</strong> : <input value={item.unitType === "kg" ? String(item.qty).replace(".", ",") : item.qty} onChange={(event) => updateItemQty(item.id, event.target.value)} />}
                          {item.unitType !== "variable" && <button type="button" onClick={() => stepItemQty(item.id, item.unitType === "kg" ? 0.05 : 1)}>+</button>}
                        </span>
                        <span className="ticket-values">
                          <span className="ticket-price">{money.format(item.unitPrice)}{item.unitType === "kg" ? "/kg" : ""}</span>
                          <strong className="ticket-line-total">{money.format(item.qty * item.unitPrice)}</strong>
                        </span>
                        <button className="row-action" type="button" onClick={() => removeItem(item.id)} aria-label={`Eliminar ${item.name}`}><Trash size={19} /></button>
                      </div>
                    ))}
                  </div>
                  <div className="ticket-footer"><span>{activeSale.items.length} ítems</span></div>
                </div>
              </section>

              <aside className="checkout-area">
                <div className="totals-panel">
                  <div className="total-row"><span>Total de la venta</span><strong>{money.format(subtotal)}</strong></div>
                  <button className="charge-button" type="button" disabled={!activeSale.items.length} onClick={requestPayment}><CashRegister size={27} weight="fill" /><kbd>F4</kbd><span>Cobrar</span></button>
                  <button className="pending-button" type="button" onClick={saveAndOpenSale}><Clock size={20} /><kbd>F2</kbd> Guardar y abrir otra venta</button>
                </div>
              </aside>
            </div>

            <section className="open-sales">
              <div className="section-heading"><div><strong>VENTAS ABIERTAS</strong><span>Seleccioná una venta para continuar.</span></div></div>
              <div className="sales-strip">
                {sales.map((sale) => (
                  <article key={sale.id} className={`sale-card ${sale.id === activeSaleId ? "current" : ""}`}>
                    <button className="sale-card-select" type="button" onClick={() => selectSale(sale)} aria-label={`Seleccionar venta ${saleNumber(sale)}`}>
                      <strong>{saleNumber(sale)}</strong>
                      <span><User size={15} /> {sale.owner}</span>
                      {sale.customer !== "Consumidor final" && <span className="sale-reference">{sale.customer}</span>}
                      <span className="sale-meta"><small>{sale.time}</small><strong>{money.format(saleTotal(sale))}</strong></span>
                      {sale.id === activeSaleId && <em>ACTUAL</em>}
                    </button>
                    <button className="sale-delete-button" type="button" onClick={(event) => requestDeleteSale(sale, event)} aria-label={`Eliminar venta ${saleNumber(sale)}`}>
                      <Trash size={17} />
                    </button>
                  </article>
                ))}
              </div>
            </section>
          </>
        )}

        <footer className="statusbar"><span><i /> Caja activa: 1</span><span>Turno abierto por {activeOwner}</span><span>Productos: {products.length}</span><button type="button" onClick={() => setFiscalHistoryOpen(true)}>Comprobantes y recuperación</button><span>Guardado automático activo</span></footer>
      </section>

      {notice && <button className="toast" type="button" onClick={() => setNotice("")}><CheckCircle size={18} weight="fill" />{notice}<X size={16} /></button>}
      {fiscalHistoryOpen && <FiscalHistoryModal onClose={() => setFiscalHistoryOpen(false)} onRefresh={async () => {
        const refreshed = await masterDataSource.bootstrap();
        setProducts(refreshed.products);
        setMovements(refreshed.movements ?? []);
      }} />}
      {pendingProduct && <ProductAmountModal product={pendingProduct.product} mode={pendingProduct.mode} onClose={() => setPendingProduct(null)} onConfirm={addProductToSale} />}
      {stockWarning && <StockWarningModal items={stockWarning} onClose={() => setStockWarning(null)} onContinue={() => { setStockWarning(null); setPaymentOpen(true); }} />}
      {paymentOpen && <PaymentModal subtotal={subtotal} onClose={() => setPaymentOpen(false)} onComplete={completePayment} draftState={paymentDraft} onDraftChange={setPaymentDraft} />}
      {fiscalChoiceOpen && pendingPayment && !fiscalInvoiceOpen && (
        <FiscalChoiceModal
          total={pendingPayment.totalToCharge}
          processing={fiscalProcessing}
          error={fiscalError}
          temporaryTestMode={isTemporaryTestMode}
          onBack={backToPaymentStep}
          onSelect={selectFiscalOption}
        />
      )}
      {deleteCandidate && <DeleteSaleModal sale={deleteCandidate} onClose={() => setDeleteCandidate(null)} onConfirm={deleteSale} />}
      {fiscalInvoiceOpen && pendingPayment && activeSale && (
        <FiscalInvoiceModal sale={activeSale} payment={pendingPayment} checkoutId={fiscalCheckoutId}
          onBack={() => setFiscalInvoiceOpen(false)}
          onCompleted={async (document) => {
            if (document.status !== "authorized" || !document.commercialCommitted) return;
            if (document.checkoutId === fiscalCheckoutId) {
              setSales((current) => current.filter((sale) => sale.fiscalCheckoutId !== document.checkoutId));
              setFiscalChoiceOpen(false);
              setPendingPayment(null);
              setPaymentDraft(defaultPaymentDraft);
            }
            setFiscalInvoiceOpen(false);
            if (window.desktopAPI?.repositories) {
              const refreshed = await masterDataSource.bootstrap();
              setProducts(refreshed.products);
              setMovements(refreshed.movements);
            }
            setNotice("Comprobante autorizado. Verificá el estado de impresión.");
          }} />
      )}
      {receipt && (
        <div className="modal-backdrop">
          <section className="success-modal" role="dialog" aria-modal="true">
            <CheckCircle className="success-icon" size={54} weight="fill" />
            <span className="eyebrow">Venta #{String(receipt.sale.id).padStart(4, "0")}</span>
            <h2>Cobro registrado</h2>
            <strong className="success-total">{money.format(receipt.totalToCharge)}</strong>
            <div className="receipt-actions">
              <button type="button"><Printer size={21} /> Imprimir ticket</button>
              <button type="button"><EnvelopeSimple size={21} /> Enviar comprobante</button>
            </div>
            <button className="confirm-payment" type="button" onClick={finishReceipt}>Volver a caja</button>
          </section>
        </div>
      )}
    </main>
  );
}
