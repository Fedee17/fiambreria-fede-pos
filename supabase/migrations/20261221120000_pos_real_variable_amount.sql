-- Importe variable in the real catalog: Productos can create it, Caja lists it and the real
-- checkout accepts the amount the operator types. It has no price and no stock (see
-- pos_products_variable_amount_check), so it never creates stock movements.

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

create or replace function pos_private.process_catalog_sale(
  actor uuid, p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint,
  p_validate_only boolean, p_approved_quote jsonb, p_test boolean
)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  max_safe constant bigint := 9007199254740991;
  sale pos_private.sales%rowtype;
  product public.pos_products%rowtype;
  entry record;
  request_body jsonb;
  snapshots jsonb := '[]';
  line_cents numeric;
  line_price bigint;
  subtotal numeric := 0;
  payable numeric;
  cash_received bigint;
  payments jsonb;
begin
  if not exists (select 1 from pos_private.staff where user_id = actor) then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  if p_request_id is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'La solicitud de venta no es válida.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 500
    or p_subtotal_cents is null or p_subtotal_cents not between 1 and max_safe then
    raise exception 'El ticket o su subtotal no es válido.' using errcode = '22023';
  end if;

  request_body := jsonb_build_array(
    p_items, p_subtotal_cents, p_first_method, p_second_method, p_first_base_cents, p_cash_received_cents
  );
  if not p_test then
    request_body := request_body || jsonb_build_array('real');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || p_request_id::text, 0));
  if p_approved_quote is null and exists (
    select 1 from pos_private.fiscal_reservations
    where operator_id = actor and request_id = p_request_id and outcome is distinct from 'rejected'
  ) then
    raise exception 'El ticket tiene una confirmación fiscal pendiente o registrada.' using errcode = '55000';
  end if;
  select * into sale from pos_private.sales where operator_id = actor and request_id = p_request_id;
  if found then
    if p_validate_only then
      raise exception 'El ticket ya está cobrado.' using errcode = '23505';
    end if;
    if sale.request_body <> request_body then
      raise exception 'La solicitud ya identifica otro cobro.' using errcode = '23505';
    end if;
    return jsonb_build_object('id', sale.id, 'total_cents', sale.total_cents, 'change_cents', sale.change_cents);
  end if;

  if p_approved_quote is null then
    if p_first_method is null or p_first_method not in ('cash', 'transfer', 'debit', 'credit', 'qr')
      or (p_second_method is not null and
        (p_second_method not in ('cash', 'transfer', 'debit', 'credit', 'qr')
          or p_second_method = p_first_method or p_first_base_cents is null
          or p_first_base_cents not between 1 and p_subtotal_cents - 1))
      or (p_second_method is null and p_first_base_cents is not null)
      or (p_cash_received_cents is not null and
        (p_second_method is not null or p_first_method <> 'cash' or p_cash_received_cents not between 0 and max_safe)) then
      raise exception 'Revisá los medios e importes del pago.' using errcode = '22023';
    end if;

    -- All checkout and stock writers must acquire product locks in the same order.
    for entry in
      select item.*, row_number() over (partition by product_id order by position)::integer as line_number
      from rows from (jsonb_to_recordset(p_items) as (
        product_id uuid, quantity_milli bigint, price_cents bigint, stock_ack_milli bigint, variable_amount_cents bigint
      )) with ordinality as item(product_id, quantity_milli, price_cents, stock_ack_milli, variable_amount_cents, position)
      order by product_id, line_number
    loop
      select * into product from public.pos_products
        where id = entry.product_id and active and is_test = p_test
          and (p_test or unit_type = 'variable' or (unit_type in ('unit', 'kg') and price_cents > 0)) for update;
      if not found then
        raise exception 'Un producto ya no está disponible en este catálogo.' using errcode = '22023';
      end if;
      if (product.unit_type <> 'variable' and entry.line_number <> 1)
        or entry.quantity_milli is null or entry.quantity_milli not between 1 and max_safe
        or (product.unit_type = 'unit' and entry.quantity_milli % 1000 <> 0) then
        raise exception 'Revisá las cantidades y los productos repetidos.' using errcode = '22023';
      end if;
      if product.unit_type = 'variable' then
        if entry.quantity_milli <> 1000 or entry.price_cents is not null or entry.stock_ack_milli is not null
          or entry.variable_amount_cents is null or entry.variable_amount_cents not between 1 and max_safe then
          raise exception 'Ingresá un importe válido para el artículo de importe variable.' using errcode = '22023';
        end if;
        line_price := entry.variable_amount_cents;
      else
        if entry.variable_amount_cents is not null or entry.price_cents is distinct from product.price_cents then
          raise exception 'Cambió el precio de un producto. Revisá el ticket.' using errcode = 'P1001';
        end if;
        line_price := product.price_cents;
      end if;
      if product.stock_milli < entry.quantity_milli and entry.stock_ack_milli is distinct from product.stock_milli then
        raise exception 'Hay stock insuficiente. Revisá y confirmá las cantidades.' using errcode = 'P1002';
      end if;
      if product.stock_milli - entry.quantity_milli < -max_safe then
        raise exception 'La existencia quedaría fuera de rango.' using errcode = '22023';
      end if;

      line_cents := div(entry.quantity_milli::numeric * line_price + 500, 1000);
      subtotal := subtotal + line_cents;
      if subtotal > max_safe then
        raise exception 'El subtotal está fuera de rango.' using errcode = '22023';
      end if;
      snapshots := snapshots || jsonb_build_array(jsonb_build_object(
        'product_id', product.id, 'code', product.code, 'barcode', product.barcode, 'name', product.name,
        'unit_type', product.unit_type, 'quantity_milli', entry.quantity_milli,
        'price_cents', line_price, 'line_number', entry.line_number,
        'average_cost_micros', product.average_cost_micros, 'subtotal_cents', line_cents,
        'stock_milli', product.stock_milli, 'stock_ack_milli', entry.stock_ack_milli
      ));
    end loop;

    if subtotal <> p_subtotal_cents then
      raise exception 'El subtotal cambió. Revisá el ticket.' using errcode = 'P1001';
    end if;
    select sum(base_cents + adjustment_cents), jsonb_agg(to_jsonb(plan)) into payable, payments
      from pos_private.payment_plan(subtotal::bigint, p_first_method, p_second_method, p_first_base_cents) as plan;
    if payable not between 1 and max_safe then
      raise exception 'El total está fuera de rango.' using errcode = '22023';
    end if;
    if p_second_method is null and p_first_method = 'cash' then
      cash_received := coalesce(p_cash_received_cents, payable::bigint);
      if cash_received < payable then
        raise exception 'El dinero recibido en efectivo no alcanza.' using errcode = '22023';
      end if;
    end if;

    if p_validate_only then
      return jsonb_build_object('subtotal', subtotal, 'totalCents', payable,
        'cashReceived', cash_received, 'items', snapshots, 'payments', payments);
    end if;
  else
    subtotal := (p_approved_quote->>'subtotal')::bigint;
    payable := (p_approved_quote->>'totalCents')::bigint;
    cash_received := (p_approved_quote->>'cashReceived')::bigint;
    snapshots := p_approved_quote->'items';
    payments := p_approved_quote->'payments';
  end if;

  insert into pos_private.sales (
    operator_id, request_id, request_body, subtotal_cents, total_cents, cash_received_cents, change_cents
  ) values (
    actor, p_request_id, request_body, subtotal, payable, cash_received, cash_received - payable
  ) returning * into sale;

  insert into pos_private.sale_payments (sale_id, method, base_cents, adjustment_cents)
    select sale.id, method, base_cents, adjustment_cents
    from jsonb_to_recordset(payments) as pay(method text, base_cents bigint, adjustment_cents bigint);

  for entry in select * from jsonb_to_recordset(snapshots) as item(
    product_id uuid, code text, barcode text, name text, unit_type text, quantity_milli bigint,
    price_cents bigint, average_cost_micros bigint, subtotal_cents bigint, stock_milli bigint, stock_ack_milli bigint, line_number integer
  ) order by product_id, line_number
  loop
    if p_approved_quote is not null then
      select * into product from public.pos_products where id = entry.product_id and is_test = p_test for update;
      if not found or (product.stock_milli is null) is distinct from (entry.stock_milli is null)
        or (product.stock_milli < entry.quantity_milli and product.stock_milli is distinct from entry.stock_ack_milli)
        or product.stock_milli - entry.quantity_milli < -max_safe then
        raise exception 'Cambió la existencia del ticket fiscal. Revisá el stock antes de reintentar.' using errcode = 'P1002';
      end if;
      entry.stock_milli := product.stock_milli;
    end if;
    insert into pos_private.sale_items (
      sale_id, product_id, code, barcode, name, unit_type, quantity_milli, price_cents, average_cost_micros, subtotal_cents, is_test, line_number
    ) values (
      sale.id, entry.product_id, entry.code, entry.barcode, entry.name, entry.unit_type, entry.quantity_milli,
      entry.price_cents, entry.average_cost_micros, entry.subtotal_cents, p_test, entry.line_number
    );
    if entry.stock_milli is not null then
      update public.pos_products set stock_milli = entry.stock_milli - entry.quantity_milli
        where id = entry.product_id;
      insert into pos_private.stock_movements (sale_id, product_id, quantity_milli, before_milli, after_milli)
        values (sale.id, entry.product_id, -entry.quantity_milli, entry.stock_milli, entry.stock_milli - entry.quantity_milli);
    end if;
  end loop;

  return jsonb_build_object('id', sale.id, 'total_cents', sale.total_cents, 'change_cents', sale.change_cents);
end;
$$;

create or replace function pos_private.cashier_real_products(p_offset integer)
returns table(id uuid, code text, barcode text, name text, unit_type text, price_cents bigint, stock_milli bigint, scale_plu text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not pos_private.is_staff() then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  if p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'La página del catálogo no es válida.' using errcode = '22023';
  end if;
  return query
    select p.id, p.code, p.barcode, p.name, p.unit_type, p.price_cents, p.stock_milli, p.scale_plu
    from public.pos_products p where not p.is_test and p.active
      and (p.unit_type = 'variable' or (p.price_cents > 0 and p.unit_type in ('unit', 'kg')))
    order by p.id offset p_offset limit 200;
end;
$$;
