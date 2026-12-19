-- Which supplier each product comes from:
-- * "Proveedor habitual": chosen by hand in Productos (optional).
-- * Last receipts of the product: supplier, date, quantity and cost, from Recepción.
-- Productos can also be searched by usual supplier.

alter table public.pos_products add column usual_supplier text
  check (usual_supplier is null or length(usual_supplier) between 1 and 150);

-- Spelling already in use for a supplier: the most recent receipt, else another product's usual supplier.
create function pos_private.known_supplier_name(p_name text)
returns text
language sql stable security definer
set search_path = ''
as $function$
  select coalesce(
    (select r.supplier from pos_private.real_receipts r
      where pos_private.receipt_supplier_key(r.supplier) = pos_private.receipt_supplier_key(p_name)
      order by r.received_on desc, r.created_at desc limit 1),
    (select p.usual_supplier from public.pos_products p
      where not p.is_test and p.usual_supplier is not null
        and pos_private.receipt_supplier_key(p.usual_supplier) = pos_private.receipt_supplier_key(p_name)
      order by p.usual_supplier limit 1));
$function$;

revoke all on function pos_private.known_supplier_name(text) from public, anon, authenticated;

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
        average_cost_micros, last_purchase_cost_micros, gain_basis_points, stock_milli, stock_min_milli, revision,
        usual_supplier
      from public.pos_products
      where not is_test and (search_text = '' or strpos(translate(lower(name), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(translate(lower(code), 'áéíóúüñ', 'aeiouun'), search_text) > 0 or strpos(translate(lower(barcode), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(translate(lower(usual_supplier), 'áéíóúüñ', 'aeiouun'), search_text) > 0)
      order by name, id offset p_offset limit 51
    )
    select jsonb_build_object(
      'products', coalesce((select jsonb_agg(to_jsonb(first_page) order by name, id)
        from (select * from page order by name, id limit 50) first_page), '[]'::jsonb),
      'has_more', (select count(*) = 51 from page),
      'categories', coalesce((select jsonb_agg(distinct category) from public.pos_products where not is_test), '[]'::jsonb),
      -- Known suppliers, one spelling per supplier key, to choose from in the sheet.
      'suppliers', coalesce((select jsonb_agg(name order by name) from (
        select distinct on (pos_private.receipt_supplier_key(name)) name
        from (
          select r.supplier as name, r.received_on as seen from pos_private.real_receipts r
          union all
          select p.usual_supplier, null from public.pos_products p where not p.is_test and p.usual_supplier is not null
        ) names
        order by pos_private.receipt_supplier_key(name), seen desc nulls last, name
      ) suppliers), '[]'::jsonb)
    )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION pos_private.real_product_details(p_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $function$
declare
  details jsonb;
  linked_units jsonb := '[]'::jsonb;
  receipts jsonb;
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

  -- The last five receipts of this product, newest first.
  select coalesce(jsonb_agg(row_data order by received_on desc, created_at desc), '[]'::jsonb) into receipts
  from (
    select r.received_on, r.created_at, jsonb_build_object(
      'supplier', r.supplier, 'received_on', r.received_on, 'quantity_milli', i.quantity_milli,
      'unit_type', i.unit_type, 'effective_cost_micros', i.effective_cost_micros
    ) as row_data
    from pos_private.real_receipt_items i
    join pos_private.real_receipts r on r.id = i.receipt_id
    where i.product_id = p_id
    order by r.received_on desc, r.created_at desc
    limit 5
  ) last_receipts;

  return details || jsonb_build_object('linked_units', linked_units, 'receipts', receipts);
end;
$function$;

create or replace function pos_private.save_real_product(p_id uuid, p_revision bigint, p_form jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  form record;
  product public.pos_products%rowtype;
  saved public.pos_products%rowtype;
  conflicting_constraint text;
  supplier_name text;
  max_safe constant bigint := 9007199254740991;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'La ficha del producto no es válida.' using errcode = '22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    code text, name text, barcode text, category text, unit_type text, scale_plu text,
    price_cents bigint, active boolean, average_cost_micros bigint,
    last_purchase_cost_micros bigint, gain_basis_points bigint, stock_min_milli bigint,
    usual_supplier text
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
  -- Usual supplier: optional. A name already known (same supplier key) keeps its spelling,
  -- so "Rim SA" and "RIM S.A." stay one supplier.
  form.usual_supplier := nullif(btrim(regexp_replace(form.usual_supplier, '[[:space:]]+', ' ', 'g')), '');
  if length(form.usual_supplier) > 150 then
    raise exception 'El nombre del proveedor admite hasta 150 caracteres.' using errcode = '22023';
  end if;
  supplier_name := coalesce(pos_private.known_supplier_name(form.usual_supplier), form.usual_supplier);
  if form.scale_plu is not null and
     (form.unit_type <> 'kg' or form.scale_plu !~ '^[0-9]{5}$' or form.scale_plu = '00000') then
    raise exception 'El PLU debe tener cinco dígitos y corresponder a un producto por kilo.' using errcode = '22023';
  end if;
  if p_revision is null then
    insert into public.pos_products (
      id, code, name, barcode, category, unit_type, scale_plu, price_cents, active,
      average_cost_micros, last_purchase_cost_micros, gain_basis_points, stock_min_milli, is_test, usual_supplier
    ) values (
      p_id, form.code, form.name, form.barcode, form.category, form.unit_type, form.scale_plu,
      form.price_cents, form.active, 0, form.last_purchase_cost_micros,
      form.gain_basis_points, form.stock_min_milli, false, supplier_name
    )
    on conflict (id) do nothing
    returning * into saved;

    if not found then
      -- If the response to the original request was lost, recover the created product.
      select * into saved from public.pos_products where id = p_id and not is_test;
      if not found then
        raise exception 'No se pudo confirmar el alta.' using errcode = 'P1003';
      end if;
    end if;
    return to_jsonb(saved);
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
  if form.last_purchase_cost_micros is distinct from product.last_purchase_cost_micros
     or form.gain_basis_points is distinct from product.gain_basis_points then
    insert into pos_private.product_cost_changes (
      product_id, changed_by, last_cost_before_micros, last_cost_after_micros, gain_before_basis_points, gain_after_basis_points
    ) values (
      product.id, auth.uid(), product.last_purchase_cost_micros, form.last_purchase_cost_micros, product.gain_basis_points, form.gain_basis_points
    );
  end if;
  update public.pos_products
  set code=form.code, name=form.name, barcode=form.barcode, category=form.category,
      unit_type=form.unit_type, scale_plu=form.scale_plu,
      active=form.active,
      last_purchase_cost_micros=form.last_purchase_cost_micros, gain_basis_points=form.gain_basis_points,
      stock_min_milli=form.stock_min_milli,
      -- A sheet from before this field existed does not send it: keep the stored supplier.
      usual_supplier=case when p_form ? 'usual_supplier' then supplier_name else product.usual_supplier end,
      revision=revision+1
  where id=product.id returning * into saved;
  if form.price_cents is distinct from product.price_cents then
    update public.pos_products set price_cents = form.price_cents
    where id = product.id returning * into saved;
  end if;
  return to_jsonb(saved);
exception when unique_violation then
  get stacked diagnostics conflicting_constraint = constraint_name;
  if conflicting_constraint = 'pos_products_code_key' then
    raise exception 'Otro producto ya usa ese código interno.' using errcode = 'P1008';
  elsif conflicting_constraint = 'pos_products_barcode_key' then
    raise exception 'Otro producto ya usa ese código de barras.' using errcode = 'P1009';
  elsif conflicting_constraint = 'pos_products_scale_plu_key' then
    raise exception 'Otro producto ya tiene ese PLU de balanza.' using errcode = 'P1006';
  end if;
  raise;
end;
$function$;

revoke all on function pos_private.real_products(text, integer) from public, anon;
revoke all on function pos_private.real_product_details(uuid) from public, anon;
revoke all on function pos_private.save_real_product(uuid, bigint, jsonb) from public, anon;
grant execute on function pos_private.real_products(text, integer) to authenticated;
grant execute on function pos_private.real_product_details(uuid) to authenticated;
grant execute on function pos_private.save_real_product(uuid, bigint, jsonb) to authenticated;
