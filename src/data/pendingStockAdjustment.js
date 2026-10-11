// Same localStorage persistence used by renderer drafts, isolated from catalog/purchases.
export const PENDING_STOCK_ADJUSTMENT_KEY = "fede-pos:pending-stock-adjustment:v1";

function validPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(payload))) return false;
  const fields = ["id", "productId", "quantity", "type", "reason", "ownerName"];
  if (Reflect.ownKeys(payload).some((key) => !fields.includes(key))) return false;
  for (const [key, limit] of [["id", 100], ["productId", 100], ["type", 100], ["reason", 500], ["ownerName", 100]]) {
    if (key === "ownerName" && payload[key] === undefined) continue;
    if (typeof payload[key] !== "string" || !payload[key].trim() || payload[key].length > limit) return false;
  }
  if (typeof payload.quantity !== "number" || !Number.isFinite(payload.quantity) || payload.quantity <= 0) return false;
  // Match IPC's decimal, half-up conversion to safe integer thousandths.
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(payload.quantity));
  if (!match) return false;
  const fraction = `${match[2] ?? ""}0000`;
  const milli = BigInt(match[1]) * 1000n + BigInt(fraction.slice(0, 3)) + (Number(fraction[3]) >= 5 ? 1n : 0n);
  return milli > 0n && milli <= BigInt(Number.MAX_SAFE_INTEGER);
}

export function loadPendingStockAdjustment(storage = window.localStorage) {
  let raw;
  try { raw = storage.getItem(PENDING_STOCK_ADJUSTMENT_KEY); }
  catch { throw new Error("No pudimos leer el ajuste pendiente. Intentá nuevamente."); }
  if (raw === null) return { payload: null, discarded: false };
  try {
    const record = JSON.parse(raw);
    if (!record || Array.isArray(record) || record.version !== 1 ||
        Object.keys(record).length !== 2 || !Object.hasOwn(record, "payload") || !validPayload(record.payload)) throw new Error();
    return { payload: record.payload, discarded: false };
  } catch {
    // Remove only this entry; never clear other renderer data.
    try { storage.removeItem(PENDING_STOCK_ADJUSTMENT_KEY); }
    catch { throw new Error("No pudimos descartar el ajuste inválido. Intentá nuevamente."); }
    return { payload: null, discarded: true };
  }
}

export function savePendingStockAdjustment(payload, storage = window.localStorage) {
  if (!validPayload(payload)) throw new Error("No pudimos conservar el ajuste pendiente. Revisá sus datos.");
  const value = JSON.stringify({ version: 1, payload });
  storage.setItem(PENDING_STOCK_ADJUSTMENT_KEY, value);
  if (storage.getItem(PENDING_STOCK_ADJUSTMENT_KEY) !== value) throw new Error("No pudimos conservar el ajuste pendiente.");
}

export function clearPendingStockAdjustment(storage = window.localStorage) {
  storage.removeItem(PENDING_STOCK_ADJUSTMENT_KEY);
  if (storage.getItem(PENDING_STOCK_ADJUSTMENT_KEY) !== null) throw new Error("No pudimos eliminar el pendiente confirmado.");
}
