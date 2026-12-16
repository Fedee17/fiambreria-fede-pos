CREATE OR REPLACE FUNCTION pos_private.real_products(p_query text, p_offset integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  search_text text := translate(lower(btrim(coalesce(p_query, ''))), 'áéíóúüñ', 'aeiouun');
begin
  perform pos_private.require_manager();
  if length(search_text) > 150 or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'La búsqueda no es válida.' using errcode = '22023';
  end if;

  return (
    with page as (
      select id, code, name, barcode, category, unit_type, scale_plu, price_cents, active,
        average_cost_micros, last_purchase_cost_micros, gain_basis_points, stock_milli, stock_min_milli, revision
      from public.pos_products
      where not is_test and (search_text = '' or strpos(translate(lower(name), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(translate(lower(code), 'áéíóúüñ', 'aeiouun'), search_text) > 0 or strpos(translate(lower(barcode), 'áéíóúüñ', 'aeiouun'), search_text) > 0)
      order by name, id offset p_offset limit 51
    )
    select jsonb_build_object(
      'products', coalesce((select jsonb_agg(to_jsonb(first_page) order by name, id)
        from (select * from page order by name, id limit 50) first_page), '[]'::jsonb),
      'has_more', (select count(*) = 51 from page),
      'categories', coalesce((select jsonb_agg(distinct category) from public.pos_products where not is_test), '[]'::jsonb)
    )
  );
end;
$function$;


create function pos_private.real_product_details(p_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $function$
declare
  details jsonb;
  linked_units jsonb := '[]'::jsonb;
begin
  perform pos_private.require_manager();
  select to_jsonb(p) into details from public.pos_products p where p.id = p_id and not p.is_test;
  if details is null then return null; end if;

  if to_regclass('pos_private.product_pack_links') is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'name', unit_product.name, 'units_per_pack', link.units_per_pack
    ) order by unit_product.name), '[]'::jsonb)
    into linked_units
    from pos_private.product_pack_links link
    join public.pos_products unit_product on unit_product.id = link.unit_product_id
    where link.pack_product_id = p_id and not unit_product.is_test and unit_product.unit_type = 'unit';
  end if;

  return details || jsonb_build_object('linked_units', linked_units);
end;
$function$;

create function public.pos_real_product_details(p_id uuid)
returns jsonb
language sql stable
set search_path = ''
as $function$ select pos_private.real_product_details(p_id); $function$;

revoke all on function pos_private.real_product_details(uuid) from public, anon, authenticated;
revoke all on function public.pos_real_product_details(uuid) from public, anon, authenticated;
grant execute on function pos_private.real_product_details(uuid) to authenticated;
grant execute on function public.pos_real_product_details(uuid) to authenticated;
