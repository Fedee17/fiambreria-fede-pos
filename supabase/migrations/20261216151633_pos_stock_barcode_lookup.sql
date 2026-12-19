create function pos_private.real_product_by_barcode(p_barcode text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $function$
declare
  lookup_code text := btrim(p_barcode);
begin
  perform pos_private.require_manager();
  if lookup_code is null or length(lookup_code) not between 1 and 80 then
    raise exception 'Ingresá un código de barras válido.' using errcode = '22023';
  end if;

  return (
    select to_jsonb(product)
    from (
      select id, code, barcode, name, unit_type, active, price_cents, stock_milli, stock_min_milli
      from public.pos_products
      where not is_test and barcode = lookup_code
    ) as product
  );
end;
$function$;

create function public.pos_real_product_by_barcode(p_barcode text)
returns jsonb
language sql stable
set search_path = ''
as $function$ select pos_private.real_product_by_barcode(p_barcode); $function$;

revoke all on function pos_private.real_product_by_barcode(text) from public, anon, authenticated;
revoke all on function public.pos_real_product_by_barcode(text) from public, anon, authenticated;
grant execute on function pos_private.real_product_by_barcode(text) to authenticated;
grant execute on function public.pos_real_product_by_barcode(text) to authenticated;
