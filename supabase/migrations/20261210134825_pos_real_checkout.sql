-- The commercial transaction is shared. Fiscal preparation and settlement
-- continue to call the existing test-only entry point.
create function pos_private.process_catalog_sale(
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
          and (p_test or (unit_type in ('unit', 'kg') and price_cents > 0)) for update;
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

revoke all on function pos_private.process_catalog_sale(uuid, uuid, jsonb, bigint, text, text, bigint, bigint, boolean, jsonb, boolean)
  from public, anon, authenticated, service_role;

create or replace function pos_private.process_test_sale(
  actor uuid, p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint,
  p_validate_only boolean, p_approved_quote jsonb
)
returns jsonb language sql security invoker set search_path = ''
as $$
  select pos_private.process_catalog_sale(actor, p_request_id, p_items, p_subtotal_cents, p_first_method,
    p_second_method, p_first_base_cents, p_cash_received_cents, p_validate_only, p_approved_quote, true);
$$;

create function pos_private.checkout_real_sale(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint,
  p_reference text, p_owner_slot smallint
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  sale_reference text := nullif(btrim(p_reference), '');
  existing pos_private.sales%rowtype;
  receipt jsonb;
  confirmed_number bigint;
begin
  if actor is null or not pos_private.is_staff() then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  if char_length(sale_reference) > 32 or sale_reference ~ '[[:cntrl:]]'
    or p_owner_slot is null or p_owner_slot not between 1 and 3 then
    raise exception 'Revisá la referencia y el dueño de la venta.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || p_request_id::text, 0));
  select * into existing from pos_private.sales where operator_id = actor and request_id = p_request_id;
  if existing.id is not null and (existing.reference, existing.owner_slot) is distinct from (sale_reference, p_owner_slot) then
    raise exception 'La solicitud ya identifica otro cobro.' using errcode = '23505';
  end if;

  receipt := pos_private.process_catalog_sale(actor, p_request_id, p_items, p_subtotal_cents, p_first_method,
    p_second_method, p_first_base_cents, p_cash_received_cents, false, null, false);
  if existing.id is null and (sale_reference is not null or p_owner_slot is not null) then
    update pos_private.sales set reference = sale_reference, owner_slot = p_owner_slot where id = (receipt->>'id')::uuid;
  end if;
  select sale_number into strict confirmed_number from pos_private.sales where id = (receipt->>'id')::uuid;
  return receipt || jsonb_build_object('reference', sale_reference, 'owner_slot', p_owner_slot, 'sale_number', confirmed_number::text, 'real_sale', true);
end;
$$;

create function pos_private.catalog_sale_history(p_query text, p_test boolean)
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
        and exists (select from pos_private.sale_items i where i.sale_id = s.id and i.is_test = p_test)
        and not exists (select from pos_private.sale_items i where i.sale_id = s.id and i.is_test <> p_test)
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

revoke all on function pos_private.catalog_sale_history(text, boolean) from public, anon, authenticated, service_role;

create or replace function pos_private.test_sale_history(p_query text)
returns jsonb language sql stable security definer set search_path = ''
as $$ select pos_private.catalog_sale_history(p_query, true); $$;

create function pos_private.real_sale_history(p_query text)
returns jsonb language sql stable security definer set search_path = ''
as $$ select pos_private.catalog_sale_history(p_query, false); $$;

create function pos_private.cashier_real_products(p_offset integer)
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
    from public.pos_products p where not p.is_test and p.active and p.price_cents > 0 and p.unit_type in ('unit', 'kg')
    order by p.id offset p_offset limit 200;
end;
$$;

create function public.pos_cashier_real_products(p_offset integer)
returns table(id uuid, code text, barcode text, name text, unit_type text, price_cents bigint, stock_milli bigint, scale_plu text)
language sql stable security invoker set search_path = ''
as $$ select * from pos_private.cashier_real_products(p_offset); $$;

create function public.pos_checkout_real_sale(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint, p_reference text, p_owner_slot smallint
)
returns jsonb language sql security invoker set search_path = ''
as $$
  select pos_private.checkout_real_sale(p_request_id, p_items, p_subtotal_cents, p_first_method,
    p_second_method, p_first_base_cents, p_cash_received_cents, p_reference, p_owner_slot);
$$;

create function public.pos_real_sale_history(p_query text)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.real_sale_history(p_query); $$;

revoke all on function pos_private.cashier_real_products(integer), public.pos_cashier_real_products(integer),
  pos_private.checkout_real_sale(uuid, jsonb, bigint, text, text, bigint, bigint, text, smallint),
  public.pos_checkout_real_sale(uuid, jsonb, bigint, text, text, bigint, bigint, text, smallint),
  pos_private.real_sale_history(text), public.pos_real_sale_history(text) from public, anon, authenticated, service_role;
grant execute on function pos_private.cashier_real_products(integer), public.pos_cashier_real_products(integer),
  pos_private.checkout_real_sale(uuid, jsonb, bigint, text, text, bigint, bigint, text, smallint),
  public.pos_checkout_real_sale(uuid, jsonb, bigint, text, text, bigint, bigint, text, smallint),
  pos_private.real_sale_history(text), public.pos_real_sale_history(text) to authenticated;

