import { createClient } from "@supabase/supabase-js";

const columns = "id,code,barcode,name,unit_type,price_cents,stock_milli,scale_plu";

export function connectSupabase({ VITE_POS_SUPABASE_URL: url, VITE_POS_SUPABASE_KEY: key }) {
  if (!url || !key?.startsWith("sb_publishable_")) return null;
  return createClient(url, key);
}

async function collectProducts(loadPage) {
  const pageSize = 200;
  const products = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await loadPage(offset, pageSize);
    if (error) throw error;
    products.push(...data);
    if (data.length < pageSize) return products.sort((a, b) => a.name.localeCompare(b.name, "es-AR"));
  }
}

export async function getProducts(client, signal) {
  const [test, real] = await Promise.all([
    collectProducts((offset, size) => client.from("pos_products").select(columns)
      .order("id").range(offset, offset + size - 1).abortSignal(signal)),
    collectProducts((offset) => client.rpc("pos_cashier_real_products", { p_offset: offset }).abortSignal(signal)),
  ]);
  return [...test, ...real.map((product) => ({ ...product, real: true }))];
}

export function confirmTestSale(client, request) {
  if (request.p_owner_slot != null) return client.rpc("pos_checkout_test_sale_for_owner", request);
  const rpc = Object.hasOwn(request, "p_reference") ? "pos_checkout_test_sale_with_reference" : "pos_checkout_test_sale";
  return client.rpc(rpc, request);
}

export function confirmRealSale(client, request) {
  return client.rpc("pos_checkout_real_sale", request);
}

export async function getTestCatalog(client, signal) {
  const { data, error } = await client.rpc("pos_test_catalog").abortSignal(signal);
  if (error) throw error;
  return { ...data, products: data.products.filter((product) => product.is_test === true) };
}

export async function getRealProducts(client, query, offset, signal) {
  const { data, error } = await client.rpc("pos_real_products", { p_query: query, p_offset: offset }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export async function findRealProductByBarcode(client, barcode, signal) {
  const { data, error } = await client.rpc("pos_real_product_by_barcode", { p_barcode: barcode }).abortSignal(signal);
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

export async function getTestSuppliersWithPurchaseTotals(client, signal) {
  const { data, error } = await client.rpc("pos_test_suppliers_with_purchase_totals").abortSignal(signal);
  if (error) throw error;
  return data;
}

const saveRpcs = { products: "pos_save_test_product", suppliers: "pos_save_test_supplier" };

export function saveTestRecord(client, entity, id, revision, form) {
  return client.rpc(saveRpcs[entity], { p_id: id, p_revision: revision, p_form: form });
}

export function confirmTestPurchase(client, request) {
  return client.rpc(request.p_draft_id ? "pos_confirm_test_purchase_draft" : "pos_confirm_test_purchase", request);
}

export async function getTestPurchaseDrafts(client, signal) {
  const { data, error } = await client.rpc("pos_test_purchase_drafts").abortSignal(signal);
  if (error) throw error;
  return data;
}

export function saveTestPurchaseDraft(client, editor, form) {
  return client.rpc("pos_save_test_purchase_draft", { p_id: editor.id, p_revision: editor.revision, p_form: form });
}

export async function getTestPurchases(client, supplierId, signal) {
  const { data, error } = await client.rpc("pos_test_purchases", { p_supplier_id: supplierId || null }).abortSignal(signal);
  if (error) throw error;
  return data;
}

export function adjustTestStock(client, request) {
  return client.rpc("pos_adjust_test_stock", request);
}

export async function getTestStockHistory(client, productId, signal) {
  const { data, error } = await client.rpc("pos_test_stock_history", { p_product_id: productId }).abortSignal(signal);
  if (error) throw error;
  return data;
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
