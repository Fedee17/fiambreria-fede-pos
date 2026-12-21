// Same arithmetic as pos_private.return_real_sale: every amount is computed on everything
// returned so far, so partial returns add up to exactly what the customer paid.

export const returnReasons = {
  charge_error: "Error al cobrar",
  customer_return: "Devolución del cliente",
  exchange: "Cambio de producto",
};

export const lineKey = (item) => `${item.product_id}:${item.line_number}`;

export const pendingMilli = (item) => item.quantity_milli - (item.returned_milli ?? 0);

export const refundedCents = (sale) => (sale.returns ?? []).reduce((sum, entry) => sum + entry.refund_cents, 0);

export const returnState = (sale) => !sale.returns?.length ? null
  : sale.items.every((item) => pendingMilli(item) === 0) ? "void" : "partial";

const halfUp = (value, divisor) => (2n * value + divisor) / (2n * divisor);

// `quantities` maps lineKey to the milli being returned; lines left out or at zero stay sold.
export function planReturn(sale, quantities) {
  const items = [];
  let returnedBase = 0n;
  for (const item of sale.items) {
    const quantity = quantities[lineKey(item)] ?? 0;
    if (quantity === 0) {
      returnedBase += BigInt(item.returned_cents);
      continue;
    }
    items.push({ product_id: item.product_id, line_number: item.line_number, quantity_milli: quantity });
    const total = item.returned_milli + quantity;
    const whole = BigInt(item.subtotal_cents);
    // A line with a promotion gives back its share of what was charged, not the list price.
    const amount = item.discount_cents > 0 ? halfUp(BigInt(total) * whole, BigInt(item.quantity_milli))
      : halfUp(BigInt(total) * BigInt(item.price_cents), 1000n);
    returnedBase += total === item.quantity_milli || amount > whole ? whole : amount;
  }
  const payments = sale.payments.map((pay) => ({
    method: pay.method,
    amount_cents: Number(halfUp(BigInt(pay.payable_cents) * returnedBase, BigInt(sale.subtotal_cents))) - pay.refunded_cents,
  }));
  return { items, payments, refund_cents: payments.reduce((sum, pay) => sum + pay.amount_cents, 0) };
}
