-- Keep pilot eligibility independent of the operator's product code.
alter table public.pos_products add column is_test boolean not null default false;
update public.pos_products set is_test = true where starts_with(code, 'TEST-');

alter table pos_private.sale_items add column is_test boolean not null default false;
update pos_private.sale_items set is_test = true where starts_with(code, 'TEST-');

alter policy pos_products_staff_read on public.pos_products
  using (active and is_test and (select pos_private.is_staff()));

create or replace function pos_private.test_catalog()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform pos_private.require_manager();
  return jsonb_build_object(
    'products', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.name, p.id) from public.pos_products p where p.is_test
    ), '[]'),
    'suppliers', coalesce((
      select jsonb_agg(to_jsonb(s) order by s.name, s.id) from pos_private.suppliers s
    ), '[]')
  );
end;
$$;

create or replace function pos_private.save_test_product(p_id uuid, p_revision bigint, p_form jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  current_product public.pos_products%rowtype;
  saved public.pos_products%rowtype;
  form record;
  resulting_stock bigint;
  price numeric;
  last_cost bigint;
  max_safe constant bigint := 9007199254740991;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'El producto no es válido.' using errcode = '22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    code text, barcode text, name text, category text, unit_type text, price_cents bigint,
    average_cost_micros bigint, gain_basis_points bigint, stock_min_milli bigint, controls_stock boolean, active boolean
  );
  if form.code is null or length(btrim(form.code)) not between 1 and 80
    or form.name is null or length(btrim(form.name)) not between 1 and 150
    or length(btrim(form.barcode)) > 80 or length(btrim(form.category)) > 100
    or form.unit_type is null or form.unit_type not in ('unit', 'kg')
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
  if not form.controls_stock and coalesce(current_product.stock_milli, 0) <> 0 then
    raise exception 'Ajustá el stock a cero antes de desactivar su control.' using errcode = 'P1004';
  end if;
  if form.controls_stock then
    resulting_stock := coalesce(current_product.stock_milli, 0);
    if form.unit_type = 'unit' and (resulting_stock % 1000 <> 0 or form.stock_min_milli % 1000 <> 0) then
      raise exception 'Los productos por unidad aceptan existencias enteras.' using errcode = 'P1004';
    end if;
  end if;

  last_cost := coalesce(current_product.last_purchase_cost_micros, form.average_cost_micros);
  price := coalesce(pos_private.price_from_cost(last_cost, form.gain_basis_points), form.price_cents);
  if price is null or price not between 0 and max_safe then
    raise exception 'Completá un precio de venta válido o el costo y la ganancia.' using errcode = '22023';
  end if;
  if p_revision is null then
    insert into public.pos_products
      (id, code, barcode, name, category, unit_type, price_cents, average_cost_micros,
       last_purchase_cost_micros, gain_basis_points, stock_milli, stock_min_milli, active, is_test)
    values
      (p_id, btrim(form.code), nullif(btrim(form.barcode), ''), btrim(form.name),
       coalesce(nullif(btrim(form.category), ''), 'Sin clasificar'), form.unit_type, price,
       coalesce(form.average_cost_micros, 0), last_cost, form.gain_basis_points,
       resulting_stock, case when form.controls_stock then form.stock_min_milli end, form.active, true)
    returning * into saved;
  else
    update public.pos_products set
      code = btrim(form.code), barcode = nullif(btrim(form.barcode), ''), name = btrim(form.name),
      category = coalesce(nullif(btrim(form.category), ''), 'Sin clasificar'), unit_type = form.unit_type,
      price_cents = price, average_cost_micros = coalesce(form.average_cost_micros, 0),
      last_purchase_cost_micros = last_cost, gain_basis_points = form.gain_basis_points,
      stock_milli = resulting_stock, stock_min_milli = case when form.controls_stock then form.stock_min_milli end,
      active = form.active, revision = revision + 1
    where id = p_id returning * into saved;
  end if;
  return to_jsonb(saved);
exception
  when unique_violation then raise exception 'Ya existe un producto con ese código o código de barras.' using errcode = '23505';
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
    select * from jsonb_to_recordset(p_items) as item(
      product_id uuid, quantity_milli bigint, price_cents bigint, stock_ack_milli bigint
    ) order by product_id
  loop
    select * into product from public.pos_products
      where id = entry.product_id and active and is_test for update;
    if not found then
      raise exception 'Un producto de prueba ya no está disponible.' using errcode = '22023';
    end if;
    if snapshots @> jsonb_build_array(jsonb_build_object('product_id', product.id))
      or entry.quantity_milli is null or entry.quantity_milli not between 1 and max_safe
      or (product.unit_type = 'unit' and entry.quantity_milli % 1000 <> 0) then
      raise exception 'Revisá las cantidades y los productos repetidos.' using errcode = '22023';
    end if;
    if entry.price_cents is distinct from product.price_cents then
      raise exception 'Cambió el precio de un producto. Revisá el ticket.' using errcode = 'P1001';
    end if;
    if product.stock_milli < entry.quantity_milli and entry.stock_ack_milli is distinct from product.stock_milli then
      raise exception 'Hay stock insuficiente. Revisá y confirmá las cantidades.' using errcode = 'P1002';
    end if;
    if product.stock_milli - entry.quantity_milli < -max_safe then
      raise exception 'La existencia quedaría fuera de rango.' using errcode = '22023';
    end if;

    line_cents := div(entry.quantity_milli::numeric * product.price_cents + 500, 1000);
    subtotal := subtotal + line_cents;
    if subtotal > max_safe then
      raise exception 'El subtotal está fuera de rango.' using errcode = '22023';
    end if;
    snapshots := snapshots || jsonb_build_array(jsonb_build_object(
      'product_id', product.id, 'code', product.code, 'barcode', product.barcode, 'name', product.name,
      'unit_type', product.unit_type, 'quantity_milli', entry.quantity_milli, 'price_cents', product.price_cents,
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
    price_cents bigint, average_cost_micros bigint, subtotal_cents bigint, stock_milli bigint
  )
  loop
    insert into pos_private.sale_items (
      sale_id, product_id, code, barcode, name, unit_type, quantity_milli, price_cents, average_cost_micros, subtotal_cents, is_test
    ) values (
      sale.id, entry.product_id, entry.code, entry.barcode, entry.name, entry.unit_type, entry.quantity_milli,
      entry.price_cents, entry.average_cost_micros, entry.subtotal_cents, true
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

create or replace function pos_private.confirm_test_purchase(
  p_request_id uuid, p_supplier_id uuid, p_document jsonb, p_items jsonb,
  p_total_cents bigint, p_declared_cents bigint, p_note text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  max_safe constant bigint := 9007199254740991;
  body jsonb;
  purchase pos_private.purchases%rowtype;
  supplier pos_private.suppliers%rowtype;
  product public.pos_products%rowtype;
  document record;
  entry record;
  seen uuid[] := '{}';
  identity text;
  gross numeric;
  subtotal numeric;
  total numeric := 0;
  effective numeric;
  margin bigint;
  price numeric;
  stock_after bigint;
  average_after numeric;
begin
  perform pos_private.require_manager();
  if p_request_id is null or p_supplier_id is null
    or jsonb_typeof(p_document) is distinct from 'object'
    or jsonb_typeof(p_items) is distinct from 'array'
    or p_total_cents is null or p_total_cents not between 0 and max_safe
    or (p_declared_cents is not null and p_declared_cents <> p_total_cents)
    or length(btrim(p_note)) > 500 then
    raise exception 'Revisá el comprobante y el total declarado.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Agregá de uno a 500 productos.' using errcode = '22023';
  end if;
  body := jsonb_build_array(p_supplier_id, p_document, p_items, p_total_cents, p_declared_cents, p_note);
  perform pg_advisory_xact_lock(hashtextextended('purchase:' || actor::text || ':' || p_request_id::text, 0));
  select * into purchase from pos_private.purchases where operator_id = actor and request_id = p_request_id;
  if found then
    if purchase.request_body <> body then
      raise exception 'La solicitud identifica otra compra.' using errcode = '23505';
    end if;
    return jsonb_build_object('id', purchase.id, 'total_cents', purchase.total_cents);
  end if;

  select * into supplier from pos_private.suppliers where id = p_supplier_id and active for share;
  if not found then
    raise exception 'Elegí un proveedor activo.' using errcode = 'P1102';
  end if;
  select * into document from jsonb_to_record(p_document) as fields(
    type text, point text, number text, reference text, date text
  );
  if document.date is null or document.date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or substr(document.date, 1, 4) < '0100' then
    raise exception 'Ingresá una fecha de comprobante válida.' using errcode = '22023';
  end if;
  identity := pos_private.purchase_document_identity(document.type, document.point, document.number, document.reference);
  insert into pos_private.purchases (
    operator_id, request_id, request_body, supplier_id, supplier_name, document_type,
    document_identity, document_date, total_cents, declared_total_cents, note
  ) values (
    actor, p_request_id, body, supplier.id, supplier.name, document.type, identity,
    document.date::date, p_total_cents, p_declared_cents, nullif(btrim(p_note), '')
  )
  on conflict (supplier_id, document_type, document_identity) do nothing
  returning * into purchase;
  if not found then
    raise exception 'Ya existe una compra de este proveedor con ese comprobante.' using errcode = 'P1101';
  end if;

  for entry in select * from jsonb_to_recordset(p_items) as item(
    product_id uuid, quantity_milli bigint, invoice_cost_micros bigint, discount_cents bigint, gain_basis_points bigint
  ) order by product_id
  loop
    if entry.product_id is null or entry.product_id = any(seen)
      or entry.quantity_milli is null or entry.quantity_milli not between 1 and max_safe
      or entry.invoice_cost_micros is null or entry.invoice_cost_micros not between 0 and max_safe
      or entry.discount_cents is null or entry.discount_cents not between 0 and max_safe then
      raise exception 'Revisá los productos repetidos, cantidades, costos y descuentos.' using errcode = '22023';
    end if;
    seen := array_append(seen, entry.product_id);
    select * into product from public.pos_products
      where id = entry.product_id and active and is_test for update;
    if not found then
      raise exception 'Un producto de la compra ya no está activo.' using errcode = 'P1102';
    end if;
    if product.unit_type = 'unit' and entry.quantity_milli % 1000 <> 0 then
      raise exception 'Los productos por unidad aceptan cantidades enteras.' using errcode = '22023';
    end if;

    gross := div(entry.quantity_milli::numeric * entry.invoice_cost_micros + 5000000, 10000000);
    if gross > max_safe or entry.discount_cents > gross then
      raise exception 'El descuento o el importe del producto está fuera de rango.' using errcode = '22023';
    end if;
    subtotal := gross - entry.discount_cents;
    total := total + subtotal;
    effective := div(subtotal * 10000000 + div(entry.quantity_milli, 2), entry.quantity_milli);
    margin := coalesce(entry.gain_basis_points, product.gain_basis_points);
    if margin is null or margin not between 0 and max_safe or effective > max_safe then
      raise exception 'Completá una ganancia y costo válidos por producto.' using errcode = '22023';
    end if;
    price := pos_private.price_from_cost(effective::bigint, margin);
    stock_after := product.stock_milli + entry.quantity_milli;
    average_after := case
      when product.stock_milli is null then product.average_cost_micros
      when product.stock_milli <= 0 then effective
      else div(product.stock_milli::numeric * product.average_cost_micros
        + entry.quantity_milli::numeric * effective + div(stock_after, 2), stock_after)
    end;
    if greatest(price, stock_after, average_after, total) > max_safe then
      raise exception 'El precio, costo, importe o stock está fuera de rango.' using errcode = '22023';
    end if;

    insert into pos_private.purchase_items (
      purchase_id, product_id, product_code, product_name, unit_type, quantity_milli, invoice_cost_micros,
      discount_cents, subtotal_cents, effective_cost_micros, gain_basis_points, price_before_cents,
      price_after_cents, average_before_micros, average_after_micros
    ) values (
      purchase.id, product.id, product.code, product.name, product.unit_type, entry.quantity_milli, entry.invoice_cost_micros,
      entry.discount_cents, subtotal, effective, margin, product.price_cents, price, product.average_cost_micros, average_after
    );
    update public.pos_products set
      stock_milli = stock_after, average_cost_micros = average_after, last_purchase_cost_micros = effective,
      gain_basis_points = margin, price_cents = price, price_auto_updated_at = purchase.created_at, revision = revision + 1
    where id = product.id;

    if product.stock_milli is not null then
      insert into pos_private.purchase_stock_movements
        (purchase_id, product_id, quantity_milli, before_milli, after_milli)
      values (purchase.id, product.id, entry.quantity_milli, product.stock_milli, stock_after);
    end if;
  end loop;

  if total <> p_total_cents then
    raise exception 'El total no coincide con los ítems del comprobante.' using errcode = '22023';
  end if;
  return jsonb_build_object('id', purchase.id, 'total_cents', purchase.total_cents);
end;
$$;

create or replace function pos_private.adjust_test_stock(p_request_id uuid, p_product_id uuid, p_quantity_milli bigint, p_reason text, p_type text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  max_safe constant bigint := 9007199254740991;
  reason_text text := btrim(p_reason);
  product public.pos_products%rowtype;
  adjustment pos_private.stock_adjustments%rowtype;
  stock_after bigint;
begin
  perform pos_private.require_manager();
  if p_request_id is null or p_product_id is null or p_quantity_milli is null or p_quantity_milli = 0
    or p_quantity_milli not between -max_safe and max_safe
    or reason_text is null or length(reason_text) not between 1 and 300
    or not coalesce(case when p_quantity_milli > 0 then p_type in ('initial', 'correction_in', 'customer_return')
      else p_type in ('correction_out', 'waste', 'own_use', 'breakage', 'shortage', 'supplier_return') end, false) then
    raise exception 'Ingresá una cantidad distinta de cero y un motivo de hasta 300 caracteres.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stock:' || actor::text || ':' || p_request_id::text, 0));
  select * into adjustment from pos_private.stock_adjustments where operator_id = actor and request_id = p_request_id;
  if found then
    if (adjustment.product_id, adjustment.quantity_milli, adjustment.reason, adjustment.adjustment_type)
      is distinct from (p_product_id, p_quantity_milli, reason_text, p_type) then
      raise exception 'La solicitud identifica otro ajuste.' using errcode = '23505';
    end if;
    return jsonb_build_object('id', adjustment.id, 'stock_milli', adjustment.after_milli);
  end if;

  select * into product from public.pos_products where id = p_product_id and is_test for update;
  if not found or product.stock_milli is null then
    raise exception 'El producto ya no controla stock.' using errcode = 'P1201';
  end if;
  if product.unit_type = 'unit' and p_quantity_milli % 1000 <> 0 then
    raise exception 'Los productos por unidad aceptan cantidades enteras.' using errcode = '22023';
  end if;
  stock_after := product.stock_milli + p_quantity_milli;
  if stock_after not between -max_safe and max_safe then
    raise exception 'La existencia quedaría fuera de rango.' using errcode = '22023';
  end if;
  update public.pos_products set stock_milli = stock_after where id = p_product_id;

  insert into pos_private.stock_adjustments (
    operator_id, request_id, product_id, product_code, product_name, unit_type, adjustment_type,
    quantity_milli, before_milli, after_milli, reason, average_cost_micros
  ) values (
    actor, p_request_id, product.id, product.code, product.name, product.unit_type, p_type,
    p_quantity_milli, product.stock_milli, stock_after, reason_text, product.average_cost_micros
  ) returning * into adjustment;

  return jsonb_build_object('id', adjustment.id, 'stock_milli', adjustment.after_milli);
end;
$$;

create or replace function pos_private.test_sale_history(p_query text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  search_text text := btrim(coalesce(p_query, ''));
  search_number bigint;
begin
  if actor is null or not pos_private.is_staff() then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  if char_length(search_text) > 36 then
    raise exception 'Revisá el número o la referencia.' using errcode = '22023';
  end if;
  if search_text ~ '^#?0*[1-9][0-9]{0,17}$' then
    search_number := ltrim(search_text, '#')::bigint;
  end if;

  return (
    with recent as (
      select s.id, s.sale_number, s.reference, s.owner_slot, s.created_at,
        s.subtotal_cents, s.total_cents, s.cash_received_cents, s.change_cents
      from pos_private.sales s
      where s.operator_id = actor
        and (search_text = '' or s.sale_number = search_number
          or strpos(lower(s.reference), lower(search_text)) > 0
          or s.id::text = lower(search_text))
        and exists (select from pos_private.sale_items i where i.sale_id = s.id and i.is_test)
        and not exists (select from pos_private.sale_items i where i.sale_id = s.id and not i.is_test)
      order by s.created_at desc, s.sale_number desc
      limit 30
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'sale_number', s.sale_number::text, 'reference', s.reference,
      'owner_slot', s.owner_slot, 'created_at', s.created_at,
      'subtotal_cents', s.subtotal_cents, 'total_cents', s.total_cents,
      'cash_received_cents', s.cash_received_cents, 'change_cents', s.change_cents,
      'items', (
        select jsonb_agg(jsonb_build_object(
          'code', i.code, 'name', i.name, 'unit_type', i.unit_type, 'quantity_milli', i.quantity_milli,
          'price_cents', i.price_cents, 'subtotal_cents', i.subtotal_cents
        ) order by i.name, i.code)
        from pos_private.sale_items i where i.sale_id = s.id
      ),
      'payments', (
        select jsonb_agg(jsonb_build_object('method', p.method, 'payable_cents', p.payable_cents) order by p.method)
        from pos_private.sale_payments p where p.sale_id = s.id
      )
    ) order by s.created_at desc, s.sale_number desc), '[]'::jsonb)
    from recent s
  );
end;
$$;
