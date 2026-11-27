import { createClient } from "@supabase/supabase-js";

const columns = "id,code,barcode,name,unit_type,price_cents,stock_milli";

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
  return client.rpc("pos_checkout_test_sale", request);
}
