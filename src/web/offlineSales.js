// Sales charged without connection. They live only on this PC until the database has them, so an
// entry leaves the queue only when the server returned the registered sale.
import { serverRejected } from "./usePendingOperation.js";

export function readQueue(storage, key) {
  const saved = storage.getItem(key);
  if (saved === null) return [];
  const queue = JSON.parse(saved);
  if (!Array.isArray(queue) || !queue.every((entry) => typeof entry?.request?.p_request_id === "string" && entry.request.p_sold_at)) {
    throw new Error("La lista de ventas por registrar está dañada.");
  }
  return queue;
}

const writeQueue = (storage, key, queue) => storage.setItem(key, JSON.stringify(queue));
const entryId = (entry) => entry.request.p_request_id;

export function enqueueSale(storage, key, entry) {
  const queue = readQueue(storage, key);
  if (!queue.some((saved) => entryId(saved) === entryId(entry))) writeQueue(storage, key, [...queue, entry]);
}

// No answer, an expired session, a busy database: the same request can still succeed later.
export const canStillRegister = (failure) =>
  !serverRejected(failure) || !/^(22|23|P0|P1|55000)/.test(failure.code);

const sessionProblem = (failure) => /^(42501|PGRST30\d)$/.test(failure?.code);

// The first answer to a checkout: keep the sale when the server could not even look at it.
export const notAnswered = (failure) => !serverRejected(failure) || sessionProblem(failure);

// Sends the sales in the order they were charged. The request id makes a resend harmless.
// Returns the failure that stopped it, or null when every sale had its answer.
export async function registerQueue({ storage, key, send, signal, retryRejected = false, onChange }) {
  for (const entry of readQueue(storage, key)) {
    if (entry.rejected && !retryRejected) continue;
    let result;
    try {
      result = await send(entry.request);
    } catch (failure) {
      result = { error: failure ?? {} };
    }
    // Another tab took Caja: it sends what is left.
    if (signal?.aborted) return null;
    const registered = !result.error && result.data?.id;
    if (!registered && canStillRegister(result.error)) return result.error ?? {};
    // Read again: more sales may have been charged meanwhile.
    writeQueue(storage, key, readQueue(storage, key).flatMap((saved) => {
      if (entryId(saved) !== entryId(entry)) return [saved];
      return registered ? [] : [{ ...saved, rejected: result.error.code }];
    }));
    onChange?.();
  }
  return null;
}

// What the customer took is no longer on the shelf, although the database does not know yet.
export function discountQueued(products, queue) {
  const sold = new Map();
  for (const { request, rejected } of queue) {
    if (rejected) continue;
    for (const { product_id: id, quantity_milli: milli } of request.p_items) sold.set(id, (sold.get(id) ?? 0) + milli);
  }
  if (!sold.size) return products;
  return products.map((product) => product.stock_milli != null && sold.has(product.id)
    ? { ...product, stock_milli: product.stock_milli - sold.get(product.id) } : product);
}

// The same shape the history returns, to print the ticket without asking the server.
export function chargedSale(items, plan, soldAt) {
  const [first, second] = plan.payments;
  const cash = !second && first.method === "cash" ? first : null;
  return {
    created_at: soldAt,
    total_cents: plan.totalCents,
    cash_received_cents: cash?.receivedAmountCents ?? null,
    change_cents: cash?.changeCents ?? null,
    items: items.map(({ product, milli, subtotal, discount = 0, promotion }) => ({
      name: product.name, unit_type: product.unit_type, quantity_milli: milli, subtotal_cents: subtotal,
      discount_cents: discount, promotion_name: promotion?.name ?? null,
    })),
    payments: plan.payments.map(({ method, payableAmountCents }) => ({ method, payable_cents: payableAmountCents })),
  };
}
