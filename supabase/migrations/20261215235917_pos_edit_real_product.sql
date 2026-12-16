CREATE OR REPLACE FUNCTION pos_private.real_products(p_query text, p_offset integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  search_text text := lower(btrim(coalesce(p_query, '')));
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
      where not is_test and (search_text = '' or strpos(lower(name), search_text) > 0
        or strpos(lower(code), search_text) > 0 or strpos(lower(barcode), search_text) > 0)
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

create function pos_private.save_real_product(p_id uuid, p_revision bigint, p_form jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $function$
declare
  form record;
  product public.pos_products%rowtype;
  saved public.pos_products%rowtype;
  max_safe constant bigint := 9007199254740991;
begin
  perform pos_private.require_manager();
  if p_id is null or p_revision is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'La ficha del producto no es válida.' using errcode = '22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    code text, name text, barcode text, category text, unit_type text, scale_plu text,
    price_cents bigint, active boolean, average_cost_micros bigint,
    last_purchase_cost_micros bigint, gain_basis_points bigint, stock_min_milli bigint
  );
  form.code := nullif(btrim(form.code),'');
  form.name := nullif(btrim(form.name),'');
  form.barcode := nullif(btrim(form.barcode),'');
  form.category := coalesce(nullif(btrim(form.category),''),'Sin clasificar');
  form.scale_plu := nullif(btrim(form.scale_plu),'');
  if form.code is null or length(form.code)>80 or form.name is null or length(form.name)>150
    or length(form.barcode)>80 or length(form.category)>100
    or form.unit_type is null or form.unit_type not in ('unit','kg')
    or form.price_cents is null or form.price_cents not between 0 and max_safe or form.active is null
    or (form.active and form.price_cents=0)
    or form.average_cost_micros not between 0 and max_safe
    or form.last_purchase_cost_micros not between 0 and max_safe
    or form.gain_basis_points not between 0 and max_safe
    or form.stock_min_milli not between 0 and max_safe
    or (form.unit_type='unit' and form.stock_min_milli % 1000 <> 0) then
    raise exception 'Revisá los campos y el precio antes de guardar.' using errcode = '22023';
  end if;
  if form.scale_plu is not null and
     (form.unit_type <> 'kg' or form.scale_plu !~ '^[0-9]{5}$' or form.scale_plu = '00000') then
    raise exception 'El PLU debe tener cinco dígitos y corresponder a un producto por kilo.' using errcode = '22023';
  end if;
  select * into product from public.pos_products where id=p_id and not is_test for update;
  if not found or product.revision is distinct from p_revision then
    raise exception 'El producto cambió o no está disponible.' using errcode = 'P1003';
  end if;
  if form.unit_type <> product.unit_type then
    if coalesce(product.stock_milli, 0) <> 0 then
      raise exception 'La unidad de venta está asociada a existencias.' using errcode = 'P1004';
    end if;
    if to_regclass('pos_private.product_pack_links') is not null then
      if exists (select 1 from pos_private.product_pack_links l where l.pack_product_id = p_id or l.unit_product_id = p_id) then
        raise exception 'La unidad de venta está asociada a un pack.' using errcode = 'P1004';
      end if;
    end if;
  end if;
  update public.pos_products
  set code=form.code, name=form.name, barcode=form.barcode, category=form.category,
      unit_type=form.unit_type, scale_plu=form.scale_plu,
      active=form.active, average_cost_micros=coalesce(form.average_cost_micros,0),
      last_purchase_cost_micros=form.last_purchase_cost_micros, gain_basis_points=form.gain_basis_points,
      stock_min_milli=form.stock_min_milli, revision=revision+1
  where id=product.id returning * into saved;
  if form.price_cents is distinct from product.price_cents then
    update public.pos_products set price_cents = form.price_cents
    where id = product.id returning * into saved;
  end if;
  return to_jsonb(saved);
end;
$function$;

create function public.pos_save_real_product(p_id uuid,p_revision bigint,p_form jsonb)
returns jsonb
language sql
set search_path = ''
as $function$ select pos_private.save_real_product(p_id,p_revision,p_form); $function$;

revoke all on function pos_private.save_real_product(uuid,bigint,jsonb) from public, anon, authenticated;
revoke all on function public.pos_save_real_product(uuid,bigint,jsonb) from public, anon, authenticated;
grant execute on function pos_private.save_real_product(uuid,bigint,jsonb) to authenticated;
grant execute on function public.pos_save_real_product(uuid,bigint,jsonb) to authenticated;
