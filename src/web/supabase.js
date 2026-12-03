import { createClient } from "@supabase/supabase-js";

const columns = "id,code,barcode,name,unit_type,price_cents,stock_milli,scale_plu";

export function connectSupabase({ VITE_POS_SUPABASE_URL: url, VITE_POS_SUPABASE_KEY: key }) {
  if (!url || !key?.startsWith("sb_publishable_")) return null;
  return createClient(url, key);
}

export async function getProducts(client, signal) {
  const pageSize = 200;
  const products = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.from("pos_products").select(columns)
      .order("id").range(offset, offset + pageSize - 1).abortSignal(signal);
    if (error) throw error;
    products.push(...data);
    if (data.length < pageSize) return products.sort((a, b) => a.name.localeCompare(b.name, "es-AR"));
  }
}

export function confirmTestSale(client, request) {
  if (request.p_owner_slot != null) return client.rpc("pos_checkout_test_sale_for_owner", request);
  const rpc = Object.hasOwn(request, "p_reference") ? "pos_checkout_test_sale_with_reference" : "pos_checkout_test_sale";
  return client.rpc(rpc, request);
}

export async function getTestCatalog(client, signal) {
  const { data, error } = await client.rpc("pos_test_catalog").abortSignal(signal);
  if (error) throw error;
  return data;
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
