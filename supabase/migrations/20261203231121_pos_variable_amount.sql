alter table public.pos_products drop constraint pos_products_unit_type_check;
alter table public.pos_products add constraint pos_products_unit_type_check check (unit_type in ('unit', 'kg', 'variable'));
alter table public.pos_products add constraint pos_products_variable_amount_check check (
  unit_type <> 'variable' or (price_cents = 0 and stock_milli is null and stock_min_milli is null)
);

-- The desktop records each manually entered amount as a separate line.
-- Existing stock movements continue to reference the first line for their product.
alter table pos_private.stock_movements drop constraint stock_movements_sale_id_product_id_fkey;
alter table pos_private.sale_items drop constraint sale_items_pkey;
alter table pos_private.sale_items add column line_number integer not null default 1;
alter table pos_private.sale_items add constraint sale_items_line_check check (
  line_number > 0 and (line_number = 1 or unit_type = 'variable')
);
alter table pos_private.sale_items add primary key (sale_id, product_id, line_number);
alter table pos_private.stock_movements add column line_number integer generated always as (1) stored;
alter table pos_private.stock_movements add constraint stock_movements_sale_item_fkey
  foreign key (sale_id, product_id, line_number) references pos_private.sale_items(sale_id, product_id, line_number);

alter table pos_private.purchase_items add constraint purchase_items_fixed_unit_check check (unit_type in ('unit', 'kg'));

create or replace function pos_private.save_test_product(p_id uuid, p_revision bigint, p_form jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  current_product public.pos_products%rowtype;
  saved public.pos_products%rowtype;
  form record;
  resulting_stock bigint;
  plu text;
  conflicting_constraint text;
  price numeric;
  last_cost bigint;
  max_safe constant bigint := 9007199254740991;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'El producto no es válido.' using errcode = '22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    code text, barcode text, scale_plu text, name text, category text, unit_type text, price_cents bigint,
    average_cost_micros bigint, gain_basis_points bigint, stock_min_milli bigint, controls_stock boolean, active boolean
  );
  if form.code is null or length(btrim(form.code)) not between 1 and 80
    or form.name is null or length(btrim(form.name)) not between 1 and 150
    or length(btrim(form.barcode)) > 80 or length(btrim(form.category)) > 100
    or form.unit_type is null or form.unit_type not in ('unit', 'kg', 'variable')
    or form.price_cents not between 0 and max_safe
    or form.average_cost_micros not between 0 and max_safe
    or form.gain_basis_points not between 0 and max_safe
    or form.stock_min_milli not between 0 and max_safe
    or form.controls_stock is null or form.active is null then
    raise exception 'Revisá el código interno, nombre e importes del producto.' using errcode = '22023';
  end if;

  select * into current_product from public.pos_products where id = p_id and is_test for update;
  if p_revision is distinct from current_product.revision then
    raise exception 'El producto cambió. Volvé a abrir la ficha.' using errcode = 'P1003';
  end if;
  if form.unit_type = 'variable' then
    form.controls_stock := false;
    form.average_cost_micros := null;
    form.gain_basis_points := null;
  end if;
  if not form.controls_stock and coalesce(current_product.stock_milli, 0) <> 0 then
    raise exception 'Ajustá el stock a cero antes de desactivar su control.' using errcode = 'P1004';
  end if;
  if form.controls_stock then
    resulting_stock := coalesce(current_product.stock_milli, 0);
    if form.unit_type = 'unit' and (resulting_stock % 1000 <> 0 or form.stock_min_milli % 1000 <> 0) then
      raise exception 'Los productos por unidad aceptan existencias enteras.' using errcode = 'P1004';
    end if;
  end if;

  if p_form ? 'scale_plu' then
    plu := nullif(btrim(form.scale_plu), '');
    if plu is not null then
      if form.unit_type <> 'kg' or plu !~ '^[0-9]{1,5}$' or plu ~ '^0+$' then
        raise exception 'Ingresá un PLU entre 1 y 99999 para un producto por kilo.' using errcode = 'P1005';
      end if;
      plu := lpad(plu, 5, '0');
    end if;
  elsif form.unit_type = 'kg' then
    if p_revision is null then
      plu := substring(btrim(form.code) from '^TEST-PLU-([0-9]{5})$');
      plu := nullif(plu, '00000');
    else
      plu := current_product.scale_plu;
    end if;
  end if;

  last_cost := coalesce(current_product.last_purchase_cost_micros, form.average_cost_micros);
  price := coalesce(pos_private.price_from_cost(last_cost, form.gain_basis_points), form.price_cents);
  if form.unit_type = 'variable' then
    price := 0;
    last_cost := null;
  end if;
  if price is null or price not between 0 and max_safe then
    raise exception 'Completá un precio de venta válido o el costo y la ganancia.' using errcode = '22023';
  end if;
  if p_revision is null then
    insert into public.pos_products
      (id, code, barcode, scale_plu, name, category, unit_type, price_cents, average_cost_micros,
       last_purchase_cost_micros, gain_basis_points, stock_milli, stock_min_milli, active, is_test)
    values
      (p_id, btrim(form.code), nullif(btrim(form.barcode), ''), plu, btrim(form.name),
       coalesce(nullif(btrim(form.category), ''), 'Sin clasificar'), form.unit_type, price,
       coalesce(form.average_cost_micros, 0), last_cost, form.gain_basis_points,
       resulting_stock, case when form.controls_stock then form.stock_min_milli end, form.active, true)
    returning * into saved;
  else
    update public.pos_products set
      code = btrim(form.code), barcode = nullif(btrim(form.barcode), ''), scale_plu = plu, name = btrim(form.name),
      category = coalesce(nullif(btrim(form.category), ''), 'Sin clasificar'), unit_type = form.unit_type,
      price_cents = price, average_cost_micros = coalesce(form.average_cost_micros, 0),
      last_purchase_cost_micros = last_cost, gain_basis_points = form.gain_basis_points,
      stock_milli = resulting_stock, stock_min_milli = case when form.controls_stock then form.stock_min_milli end,
      active = form.active, revision = revision + 1
    where id = p_id returning * into saved;
  end if;
  return to_jsonb(saved);
exception
  when unique_violation then
    get stacked diagnostics conflicting_constraint = constraint_name;
    if conflicting_constraint = 'pos_products_scale_plu_key' then
      raise exception 'Otro producto ya tiene ese PLU de balanza.' using errcode = 'P1006';
    end if;
    raise exception 'Ya existe un producto con ese código o código de barras.' using errcode = '23505';
end;
$$;

create or replace function pos_private.checkout_test_sale(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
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
begin
  if actor is null or not pos_private.is_staff() then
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
  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || p_request_id::text, 0));
  select * into sale from pos_private.sales where operator_id = actor and request_id = p_request_id;
  if found then
    if sale.request_body <> request_body then
      raise exception 'La solicitud ya identifica otro cobro.' using errcode = '23505';
    end if;
    return jsonb_build_object('id', sale.id, 'total_cents', sale.total_cents, 'change_cents', sale.change_cents);
  end if;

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
      where id = entry.product_id and active and is_test for update;
    if not found then
      raise exception 'Un producto de prueba ya no está disponible.' using errcode = '22023';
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
      'stock_milli', product.stock_milli
    ));
  end loop;

  if subtotal <> p_subtotal_cents then
    raise exception 'El subtotal cambió. Revisá el ticket.' using errcode = 'P1001';
  end if;
  select sum(base_cents + adjustment_cents) into payable
    from pos_private.payment_plan(subtotal::bigint, p_first_method, p_second_method, p_first_base_cents);
  if payable not between 1 and max_safe then
    raise exception 'El total está fuera de rango.' using errcode = '22023';
  end if;
  if p_second_method is null and p_first_method = 'cash' then
    cash_received := coalesce(p_cash_received_cents, payable::bigint);
    if cash_received < payable then
      raise exception 'El dinero recibido en efectivo no alcanza.' using errcode = '22023';
    end if;
  end if;

  insert into pos_private.sales (
    operator_id, request_id, request_body, subtotal_cents, total_cents, cash_received_cents, change_cents
  ) values (
    actor, p_request_id, request_body, subtotal, payable, cash_received, cash_received - payable
  ) returning * into sale;

  insert into pos_private.sale_payments (sale_id, method, base_cents, adjustment_cents)
    select sale.id, method, base_cents, adjustment_cents
    from pos_private.payment_plan(subtotal::bigint, p_first_method, p_second_method, p_first_base_cents);

  for entry in select * from jsonb_to_recordset(snapshots) as item(
    product_id uuid, code text, barcode text, name text, unit_type text, quantity_milli bigint,
    price_cents bigint, average_cost_micros bigint, subtotal_cents bigint, stock_milli bigint, line_number integer
  )
  loop
    insert into pos_private.sale_items (
      sale_id, product_id, code, barcode, name, unit_type, quantity_milli, price_cents, average_cost_micros, subtotal_cents, is_test, line_number
    ) values (
      sale.id, entry.product_id, entry.code, entry.barcode, entry.name, entry.unit_type, entry.quantity_milli,
      entry.price_cents, entry.average_cost_micros, entry.subtotal_cents, true, entry.line_number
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
