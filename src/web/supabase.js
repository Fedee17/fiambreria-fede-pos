import { createClient } from "@supabase/supabase-js";
import { attachPromotions } from "./promotionModel.js";

const columns = "id,code,barcode,name,unit_type,price_cents,stock_milli,scale_plu";

export function connectSupabase({ VITE_POS_SUPABASE_URL: url, VITE_POS_SUPABASE_KEY: key }) {
  if (!url || !key?.startsWith("sb_publishable_")) return null;
  return createClient(url, key);
}

// The first page alone tells a short catalog apart; a long one continues several pages at a time.
export async function collectProducts(loadPage, pageSize = 200, parallelPages = 6) {
  const products = [];
  for (let offset = 0, pages = 1; ; offset += pages * pageSize, pages = parallelPages) {
    const start = offset;
    const results = await Promise.all(Array.from({ length: pages }, (_, page) => loadPage(start + page * pageSize, pageSize)));
    for (const { data, error } of results) {
      if (error) throw error;
      products.push(...data);
      if (data.length < pageSize) return products.sort((a, b) => a.name.localeCompare(b.name, "es-AR"));
    }
  }
}

// A confirmation with no answer stops waiting and stays pending: retrying sends the same
// request id, so the database never registers it twice.
const confirmTimeoutMs = 15000;
// At the counter the customer is waiting, and a sale with no answer is kept and sent again.
const saleTimeoutMs = 5000;

export function withDeadline(query, ms = confirmTimeoutMs) {
  const signal = AbortSignal.timeout(ms);
  const expired = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  return Promise.race([query.abortSignal(signal), expired]);
}

export async function getProducts(client, signal) {
  const [test, real, promotions] = await Promise.all([
    collectProducts((offset, size) => client.from("pos_products").select(columns)
      .order("id").range(offset, offset + size - 1).abortSignal(signal)),
    collectProducts((offset) => client.rpc("pos_cashier_real_products", { p_offset: offset }).abortSignal(signal)),
    client.rpc("pos_cashier_promotions").abortSignal(signal).then(({ data, error }) => { if (error) throw error; return data; }),
  ]);
  return [...test, ...attachPromotions(real.map((product) => ({ ...product, real: true })), promotions)];
}

export function confirmTestSale(client, request) {
  if (request.p_owner_slot != null) return client.rpc("pos_checkout_test_sale_for_owner", request);
  const rpc = Object.hasOwn(request, "p_reference") ? "pos_checkout_test_sale_with_reference" : "pos_checkout_test_sale";
  return client.rpc(rpc, request);
}

export function confirmRealSale(client, request) {
  return withDeadline(client.rpc("pos_checkout_real_sale", request), saleTimeoutMs);
}

export function returnRealSale(client, request) {
  return withDeadline(client.rpc("pos_return_real_sale", request));
}

export function voidRealReceipt(client, id) {
  return withDeadline(client.rpc("pos_void_real_receipt", { p_id: id }));
}

export function confirmRealReceipt(client, { p_request_id, p_form }) {
  return withDeadline(client.rpc("pos_confirm_real_receipt", { p_id: p_request_id, p_form }));
}

export async function getPromotions(client, signal) {
  const { data, error } = await client.rpc("pos_promotions").abortSignal(signal);
  if (error) throw error;
  return data;
}

export function savePromotion(client, { id, revision, form }) {
  return withDeadline(client.rpc("pos_save_promotion", { p_id: id, p_revision: revision, p_form: form }));
}

export async function getRealProducts(client, query, offset, signal) {
  const { data, error } = await client.rpc("pos_real_products", { p_query: query, p_offset: offset }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function getRealSuppliers(client, query, signal) {
  const { data, error } = await client.rpc("pos_real_suppliers", { p_query: query }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function saveRealSupplier(client, revision, form) {
  const { data, error } = await client.rpc("pos_save_real_supplier", { p_revision: revision, p_form: form });
  if (error) throw error;
  return data;
}

export async function findRealProductByBarcode(client, barcode, signal) {
  const { data, error } = await client.rpc("pos_real_product_by_barcode", { p_barcode: barcode }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function adjustRealStock(client, requestId, productId, type, quantityMilli) {
  const { data, error } = await client.rpc("pos_adjust_real_stock", {
    p_request_id: requestId, p_product_id: productId, p_type: type, p_quantity_milli: quantityMilli,
  });
  if (error) throw error;
  return data;
}

export async function getRealStockDetail(client, id, offset, signal) {
  const { data, error } = await client.rpc("pos_real_stock_detail", { p_id: id, p_offset: offset }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function getRealRestock(client, offset, signal) {
  const { data, error } = await client.rpc("pos_real_restock", { p_offset: offset }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function getRealProductDetails(client, id, signal) {
  let request = client.rpc("pos_real_product_details", { p_id: id });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  return data;
}

export function saveRealProductPrice(client, { id, revision }, price, active) {
  return client.rpc("pos_save_real_product_price", {
    p_id: id, p_revision: revision, p_price_cents: price, p_active: active,
  });
}

export function saveRealProduct(client, { id, revision }, form) {
  return client.rpc("pos_save_real_product", { p_id: id, p_revision: revision, p_form: form });
}

export async function getTestSaleHistory(client, query, signal) {
  const { data, error } = await client.rpc("pos_test_sale_history", { p_query: query }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function getRealSaleHistory(client, query, signal) {
  const { data, error } = await client.rpc("pos_real_sale_history", { p_query: query }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function getRealDashboard(client, { from, to, compareFrom }, signal) {
  const { data, error } = await client.rpc("pos_real_dashboard", { p_from: from, p_to: to, p_compare_from: compareFrom }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function getCashStatus(client, ownerSlot, signal) {
  const { data, error } = await client.rpc("pos_cash_status", { p_owner_slot: ownerSlot }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export function openCash(client, request) {
  return withDeadline(client.rpc("pos_open_cash", request));
}

export function addCashMovement(client, request) {
  return withDeadline(client.rpc("pos_add_cash_movement", request));
}

export function voidCashMovement(client, id, ownerSlot) {
  return withDeadline(client.rpc("pos_void_cash_movement", { p_id: id, p_owner_slot: ownerSlot }));
}

export function closeCash(client, request) {
  return withDeadline(client.rpc("pos_close_cash", request));
}

export function saveCashSettings(client, revision, form) {
  return withDeadline(client.rpc("pos_save_cash_settings", { p_revision: revision, p_form: form }));
}
