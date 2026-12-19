-- Productos: the internal code of a new real product is assigned automatically (next free
-- number). Stock: every staff member can adjust the stock of a real product, choosing one of
-- the usual reasons; a recount sets the counted quantity and records the difference.

create function pos_private.next_real_product_code()
returns text
language sql stable security definer set search_path = ''
as $$
  select (coalesce(max(code::numeric), 0) + 1)::text
  from public.pos_products where code ~ '^[0-9]{1,15}$';
$$;
revoke all on function pos_private.next_real_product_code() from public, anon, authenticated, service_role;

-- Products created before this change carry their own id as a hidden placeholder code:
-- each one takes the next free number, in name order.
do $$
declare
  item record;
begin
  for item in select id from public.pos_products where not is_test and code = id::text order by name, id loop
    update public.pos_products set code = pos_private.next_real_product_code() where id = item.id;
  end loop;
end;
$$;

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
    or form.unit_type is null or form.unit_type not in ('unit','kg','variable')
    or form.price_cents is null or form.price_cents not between 0 and max_safe or form.active is null
    or (form.active and form.price_cents=0 and form.unit_type <> 'variable')
    -- Importe variable: the amount is typed at the counter; no price and no stock.
    or (form.unit_type='variable' and (form.price_cents<>0 or form.stock_min_milli is not null))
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
    -- The internal code is assigned here: the next free number, never typed.
    perform pg_advisory_xact_lock(hashtextextended('pos:real-product-code', 0));
    form.code := pos_private.next_real_product_code();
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
  -- The variable-amount check needs price 0 before the row becomes variable.
  if form.unit_type = 'variable' and product.price_cents <> 0 then
    update public.pos_products set price_cents = 0 where id = product.id;
  end if;
  update public.pos_products
  set code=form.code, name=form.name, barcode=form.barcode, category=form.category,
      unit_type=form.unit_type, scale_plu=form.scale_plu,
      stock_milli=case when form.unit_type='variable' then null else stock_milli end,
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

create function pos_private.real_stock_adjustment_reason(p_type text)
returns text
language sql immutable set search_path = ''
as $$
  select case p_type
    when 'count' then 'Recuento'
    when 'waste' then 'Vencimiento o merma'
    when 'breakage' then 'Rotura'
    when 'own_use' then 'Consumo propio'
    when 'supplier_return' then 'Devolución a proveedor'
    when 'customer_return' then 'Devolución de cliente'
    when 'correction_in' then 'Corrección (suma)'
    when 'correction_out' then 'Corrección (resta)'
  end;
$$;
revoke all on function pos_private.real_stock_adjustment_reason(text) from public, anon, authenticated, service_role;

-- p_quantity_milli is always positive: the counted stock for a recount, otherwise the amount
-- the reason adds or removes. Retrying the same request returns the first result.
create function pos_private.adjust_real_stock(p_request_id uuid, p_product_id uuid, p_type text, p_quantity_milli bigint)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  max_safe constant bigint := 9007199254740991;
  reason_text text := pos_private.real_stock_adjustment_reason(p_type);
  product public.pos_products%rowtype;
  adjustment pos_private.stock_adjustments%rowtype;
  delta bigint;
begin
  if actor is null or not pos_private.is_staff() then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  if p_request_id is null or p_product_id is null or reason_text is null or p_quantity_milli is null
    or p_quantity_milli not between 0 and max_safe or (p_type <> 'count' and p_quantity_milli = 0) then
    raise exception 'Elegí un motivo e ingresá una cantidad mayor que cero.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stock:' || actor::text || ':' || p_request_id::text, 0));
  select * into adjustment from pos_private.stock_adjustments where operator_id = actor and request_id = p_request_id;
  if found then
    if adjustment.product_id is distinct from p_product_id or adjustment.adjustment_type is distinct from p_type
      or (case when p_type = 'count' then adjustment.after_milli else abs(adjustment.quantity_milli) end) <> p_quantity_milli then
      raise exception 'La solicitud identifica otro ajuste.' using errcode = '23505';
    end if;
    return jsonb_build_object('id', adjustment.id, 'stock_milli', adjustment.after_milli);
  end if;

  select * into product from public.pos_products where id = p_product_id and not is_test for update;
  if not found or product.stock_milli is null then
    raise exception 'El producto no controla stock.' using errcode = 'P1201';
  end if;
  if product.unit_type = 'unit' and p_quantity_milli % 1000 <> 0 then
    raise exception 'Los productos por unidad aceptan cantidades enteras.' using errcode = '22023';
  end if;
  delta := case
    when p_type = 'count' then p_quantity_milli - product.stock_milli
    when p_type in ('customer_return', 'correction_in') then p_quantity_milli
    else -p_quantity_milli end;
  -- A recount that matches the stock changes nothing.
  if delta = 0 then
    return jsonb_build_object('id', null, 'stock_milli', product.stock_milli);
  end if;
  if product.stock_milli + delta not between -max_safe and max_safe then
    raise exception 'La existencia quedaría fuera de rango.' using errcode = '22023';
  end if;
  update public.pos_products set stock_milli = stock_milli + delta where id = product.id;

  insert into pos_private.stock_adjustments (
    operator_id, request_id, product_id, product_code, product_name, unit_type, adjustment_type,
    quantity_milli, before_milli, after_milli, reason, average_cost_micros
  ) values (
    actor, p_request_id, product.id, product.code, product.name, product.unit_type, p_type,
    delta, product.stock_milli, product.stock_milli + delta, reason_text, coalesce(product.average_cost_micros, 0)
  ) returning * into adjustment;

  return jsonb_build_object('id', adjustment.id, 'stock_milli', adjustment.after_milli);
end;
$$;
revoke all on function pos_private.adjust_real_stock(uuid, uuid, text, bigint) from public, anon, authenticated, service_role;
grant execute on function pos_private.adjust_real_stock(uuid, uuid, text, bigint) to authenticated;

create function public.pos_adjust_real_stock(p_request_id uuid, p_product_id uuid, p_type text, p_quantity_milli bigint)
returns jsonb
language sql security invoker set search_path = ''
as $$ select pos_private.adjust_real_stock(p_request_id, p_product_id, p_type, p_quantity_milli); $$;
revoke all on function public.pos_adjust_real_stock(uuid, uuid, text, bigint) from public, anon, authenticated, service_role;
grant execute on function public.pos_adjust_real_stock(uuid, uuid, text, bigint) to authenticated;
