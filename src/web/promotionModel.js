import { parseGainBasisPoints, parseMoneyCents, parseQuantityMilli } from "./numberInput.js";

// Same arithmetic as pos_private.best_promotion: each line takes the one promotion that saves the
// most, never all of it. The catalog brings the promotions of each product, also without connection.

export const promotionKinds = {
  percent: "Descuento %",
  bundle: "Llevá N, pagá menos",
  quantity_price: "Precio por cantidad",
};

export const weekdayNames = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

const zone = "America/Argentina/Buenos_Aires";
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
const weekdayFormat = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short" });
const isoWeekdays = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

// The shop's date ("2026-12-21") and ISO weekday (1 = Monday) at a moment.
export function businessDay(at) {
  return { day: dayFormat.format(at), weekday: isoWeekdays[weekdayFormat.format(at)] };
}

const halfUp = (value, divisor) => (2n * value + divisor) / (2n * divisor);

export function promotionApplies(promotion, { day, weekday }) {
  return (!promotion.starts_on || promotion.starts_on <= day) && (!promotion.ends_on || promotion.ends_on >= day)
    && (!promotion.weekdays?.length || promotion.weekdays.includes(weekday));
}

function saving(promotion, { product, milli }, gross) {
  const price = BigInt(product.price_cents);
  const quantity = BigInt(milli);
  if (promotion.kind === "percent") return halfUp(gross * BigInt(promotion.percent_bp), 10000n);
  if (promotion.kind === "quantity_price") {
    const special = BigInt(promotion.special_price_cents);
    return milli >= promotion.min_quantity_milli && special < price ? gross - halfUp(quantity * special, 1000n) : 0n;
  }
  if (promotion.kind === "bundle" && product.unit_type === "unit") {
    const groups = quantity / (1000n * BigInt(promotion.group_size));
    return halfUp(groups * price * BigInt(promotion.percent_bp), 10000n);
  }
  return 0n;
}

// A ticket line with its promotion: `gross` at list price, `discount` and `subtotal` = gross - discount.
export function promotedItem(item, at = new Date()) {
  const gross = item.subtotal;
  const plain = { ...item, gross, discount: 0, promotion: null };
  const offers = item.product.promotions ?? [];
  if (!offers.length || !["unit", "kg"].includes(item.product.unit_type) || gross <= 1) return plain;
  const today = businessDay(at);
  let best = null;
  for (const promotion of offers) {
    if (!promotionApplies(promotion, today)) continue;
    const offered = saving(promotion, item, BigInt(gross));
    const amount = Number(offered < BigInt(gross - 1) ? offered : BigInt(gross - 1));
    if (amount > 0 && (!best || amount > best.amount)) best = { promotion, amount };
  }
  return best ? { ...item, gross, discount: best.amount, promotion: best.promotion, subtotal: gross - best.amount } : plain;
}

// The price tags of the Caja shelf: first the products on promotion today, then the rest of the
// catalog, each group by name. `promotion` is the offer that applies today, or null.
export function shelfOffers(products, at = new Date(), limit = 12) {
  const today = businessDay(at);
  const byName = (left, right) => left.product.name.localeCompare(right.product.name, "es");
  const offers = products.flatMap((product) => {
    if (!["unit", "kg"].includes(product.unit_type)) return [];
    return [{ product, promotion: product.promotions?.find((offer) => promotionApplies(offer, today)) ?? null }];
  });
  return [...offers.filter(({ promotion }) => promotion).sort(byName), ...offers.filter(({ promotion }) => !promotion).sort(byName)]
    .slice(0, limit);
}

// The catalog gets, for each product, the promotions that may apply to it.
export function attachPromotions(products, promotions) {
  const byProduct = new Map();
  for (const { product_ids: ids, ...promotion } of promotions) {
    for (const id of ids) byProduct.set(id, [...(byProduct.get(id) ?? []), promotion]);
  }
  return products.map((product) => byProduct.has(product.id) ? { ...product, promotions: byProduct.get(product.id) } : product);
}

// What a promotion offers, in a few words: "10 %", "3x2", "2da al 50 %", "Desde 0,500 kg a $12.000,00".
export function promotionSummary(promotion, formatMoney, formatQuantity) {
  const percent = (bp) => `${(bp / 100).toLocaleString("es-AR", { maximumFractionDigits: 2 })} %`;
  if (promotion.kind === "percent") return `${percent(promotion.percent_bp)} de descuento`;
  if (promotion.kind === "bundle") {
    return promotion.percent_bp === 10000 ? `${promotion.group_size}x${promotion.group_size - 1}`
      : `${promotion.group_size}ª al ${percent(10000 - promotion.percent_bp)}`;
  }
  return `Desde ${formatQuantity(promotion.min_quantity_milli)} a ${formatMoney(promotion.special_price_cents)}`;
}

// The form of the Promociones screen: typed text in, the figures the database keeps out.
export const bundlePresets = [["2x1", 2, "100"], ["3x2", 3, "100"], ["2ª al 50 %", 2, "50"]];

const decimalText = (value, scale) => value == null ? ""
  : (value / scale).toLocaleString("es-AR", { useGrouping: false, maximumFractionDigits: Math.log10(scale) });

export function promotionDraft(promotion) {
  if (!promotion) {
    return { name: "", kind: "percent", percent: "10", groupSize: "3", groupPercent: "100", minQuantity: "", specialPrice: "",
      products: [], categories: [], startsOn: "", endsOn: "", weekdays: [], active: true };
  }
  return {
    name: promotion.name, kind: promotion.kind,
    percent: promotion.kind === "percent" ? decimalText(promotion.percent_bp, 100) : "10",
    groupSize: String(promotion.group_size ?? 3),
    groupPercent: promotion.kind === "bundle" ? decimalText(promotion.percent_bp, 100) : "100",
    minQuantity: decimalText(promotion.min_quantity_milli, 1000),
    specialPrice: decimalText(promotion.special_price_cents, 100),
    products: promotion.products ?? [], categories: promotion.categories ?? [],
    startsOn: promotion.starts_on ?? "", endsOn: promotion.ends_on ?? "", weekdays: promotion.weekdays ?? [],
    active: promotion.active,
  };
}

function percentBp(text, { allowWhole = false } = {}) {
  const bp = parseGainBasisPoints(text, "el porcentaje");
  if (bp == null || bp < 1 || bp > (allowWhole ? 10000 : 9999)) throw new Error(allowWhole ? "Ingresá un porcentaje entre 0,01 y 100." : "Ingresá un porcentaje entre 0,01 y 99,99.");
  return bp;
}

// The name may be left empty: the promotion is called by what it offers ("3x2 · Quesos").
export function promotionPayload(draft, { formatMoney, formatQuantity }) {
  if (!draft.products.length && !draft.categories.length) throw new Error("Elegí al menos un producto o un rubro.");
  if (draft.startsOn && draft.endsOn && draft.endsOn < draft.startsOn) throw new Error("La fecha de fin es anterior a la de inicio.");
  const form = { kind: draft.kind, product_ids: draft.products.map((product) => product.id), categories: draft.categories,
    starts_on: draft.startsOn || null, ends_on: draft.endsOn || null,
    weekdays: draft.weekdays.length && draft.weekdays.length < 7 ? [...draft.weekdays].sort() : null, active: draft.active };
  if (draft.kind === "percent") form.percent_bp = percentBp(draft.percent);
  if (draft.kind === "bundle") {
    const size = Number(draft.groupSize);
    if (!Number.isInteger(size) || size < 2 || size > 20) throw new Error("La cantidad del grupo va de 2 a 20.");
    form.group_size = size;
    form.percent_bp = percentBp(draft.groupPercent, { allowWhole: true });
  }
  if (draft.kind === "quantity_price") {
    const quantity = parseQuantityMilli(draft.minQuantity, "la cantidad mínima");
    const price = parseMoneyCents(draft.specialPrice, "el precio especial");
    if (!quantity) throw new Error("Ingresá desde qué cantidad vale el precio especial.");
    if (!price) throw new Error("Ingresá el precio especial.");
    form.min_quantity_milli = quantity;
    form.special_price_cents = price;
  }
  const target = [...draft.categories, ...draft.products.map((product) => product.name)];
  const automatic = `${promotionSummary(form, formatMoney, formatQuantity)} · ${target.slice(0, 2).join(", ")}${target.length > 2 ? "…" : ""}`;
  form.name = (draft.name.trim() || automatic).slice(0, 60).trim();
  return form;
}

// "Activa", "Pausada", "Vencida" or "Desde 01/01" for one that has not started.
export function promotionStatus(promotion, at = new Date()) {
  const { day } = businessDay(at);
  if (!promotion.active) return "Pausada";
  if (promotion.ends_on && promotion.ends_on < day) return "Vencida";
  if (promotion.starts_on && promotion.starts_on > day) return "Programada";
  return "Activa";
}
