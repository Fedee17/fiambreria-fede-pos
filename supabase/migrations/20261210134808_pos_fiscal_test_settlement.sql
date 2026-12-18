alter table pos_private.fiscal_reservations
  add column outcome text check (outcome in ('authorized', 'rejected')),
  add column sale_id uuid unique references pos_private.sales(id),
  add constraint fiscal_test_sale_matches_outcome
    check ((sale_id is not null) = (outcome is not distinct from 'authorized'));

alter table pos_private.fiscal_reservations
  drop constraint fiscal_reservations_issuer_cuit_point_of_sale_document_type_key;

create unique index fiscal_test_pending_document
  on pos_private.fiscal_reservations(issuer_cuit, point_of_sale, document_type)
  where outcome is null;

create unique index fiscal_test_reserved_number
  on pos_private.fiscal_reservations(issuer_cuit, point_of_sale, document_type, document_number)
  where outcome is distinct from 'rejected';

-- Quote and settlement share the commercial calculation. A reserved quote
-- freezes prices and payments, while settlement uses the current stock rows.
create function pos_private.process_test_sale(
  actor uuid, p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint,
  p_validate_only boolean, p_approved_quote jsonb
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
      select * into product from public.pos_products where id = entry.product_id and is_test for update;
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

revoke all on function pos_private.process_test_sale(uuid, uuid, jsonb, bigint, text, text, bigint, bigint, boolean, jsonb)
  from public, anon, authenticated, service_role;

create or replace function pos_private.checkout_test_sale(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint
)
returns jsonb language sql security definer set search_path = ''
as $$
  select pos_private.process_test_sale(auth.uid(), p_request_id, p_items, p_subtotal_cents,
    p_first_method, p_second_method, p_first_base_cents, p_cash_received_cents, false, null);
$$;

create type pos_private.fiscal_test_checkout_input as (
  p_items jsonb, p_subtotal_cents bigint, p_first_method text, p_second_method text,
  p_first_base_cents bigint, p_cash_received_cents bigint, p_reference text, p_owner_slot smallint
);

create function pos_private.prepare_fiscal_test_sale(
  p_operator_id uuid, p_request_id uuid, p_point_of_sale integer,
  p_document_type integer, p_document_number integer, p_document_date date, p_checkout jsonb
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  reservation pos_private.fiscal_reservations%rowtype;
  checkout pos_private.fiscal_test_checkout_input;
  quote jsonb;
  test_issuer constant text := '20111111112';
begin
  if p_request_id is null or not exists (select 1 from pos_private.staff where user_id = p_operator_id) then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_operator_id::text || ':' || p_request_id::text, 0));
  select * into reservation from pos_private.fiscal_reservations
    where operator_id = p_operator_id and request_id = p_request_id;
  if found then
    if (reservation.issuer_cuit, reservation.point_of_sale, reservation.document_type, reservation.snapshot->'checkout')
      is distinct from (test_issuer, p_point_of_sale, p_document_type, p_checkout) then
      raise exception 'El ticket ya tiene un comprobante reservado con otros datos.' using errcode = '22023';
    end if;
    return to_jsonb(reservation) || jsonb_build_object('should_send', false);
  end if;

  checkout := jsonb_populate_record(null::pos_private.fiscal_test_checkout_input, p_checkout);
  if checkout.p_owner_slot is null or checkout.p_owner_slot not between 1 and 3
    or char_length(btrim(checkout.p_reference)) > 32 or checkout.p_reference ~ '[[:cntrl:]]' then
    raise exception 'Revisá la referencia y el dueño de la venta.' using errcode = 'P1101';
  end if;
  begin
    quote := pos_private.process_test_sale(p_operator_id, p_request_id, checkout.p_items, checkout.p_subtotal_cents,
      checkout.p_first_method, checkout.p_second_method, checkout.p_first_base_cents, checkout.p_cash_received_cents,
      true, null);
  exception when sqlstate 'P1001' or sqlstate 'P1002' or invalid_parameter_value then
    raise exception 'Revisá los productos y el pago antes de la simulación.' using errcode = 'P1101';
  end;

  return public.pos_reserve_fiscal_test_invoice(p_operator_id, p_request_id, test_issuer, p_point_of_sale,
    p_document_type, p_document_number, p_document_date, quote || jsonb_build_object('checkout', p_checkout));
end;
$$;

create function pos_private.settle_fiscal_test_sale(
  p_operator_id uuid, p_request_id uuid, p_status text, p_document jsonb
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  reservation pos_private.fiscal_reservations%rowtype;
  checkout pos_private.fiscal_test_checkout_input;
  receipt jsonb;
  sale pos_private.sales%rowtype;
begin
  if p_request_id is null or not exists (select 1 from pos_private.staff where user_id = p_operator_id) then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_operator_id::text || ':' || p_request_id::text, 0));
  select * into strict reservation from pos_private.fiscal_reservations
    where operator_id = p_operator_id and request_id = p_request_id for update;
  if reservation.issuer_cuit <> '20111111112' or not (reservation.snapshot ? 'checkout')
    or p_status is null or p_status not in ('authorized', 'rejected')
    or p_document is distinct from jsonb_build_object(
      'pointOfSale', reservation.point_of_sale, 'type', reservation.document_type, 'number', reservation.document_number,
      'date', reservation.document_date, 'totalCents', reservation.snapshot->'totalCents'
    ) then
    raise exception 'El resultado no coincide con el comprobante de prueba reservado.' using errcode = '22023';
  end if;
  if reservation.outcome is not null and reservation.outcome <> p_status then
    raise exception 'El comprobante de prueba ya tiene otro resultado.' using errcode = '22023';
  end if;
  if p_status = 'rejected' then
    update pos_private.fiscal_reservations set outcome = p_status
      where operator_id = p_operator_id and request_id = p_request_id and outcome is null;
    return jsonb_build_object('status', p_status, 'document', p_document);
  end if;

  if reservation.sale_id is null then
    checkout := jsonb_populate_record(null::pos_private.fiscal_test_checkout_input, reservation.snapshot->'checkout');
    receipt := pos_private.process_test_sale(p_operator_id, p_request_id, checkout.p_items, checkout.p_subtotal_cents,
      checkout.p_first_method, checkout.p_second_method, checkout.p_first_base_cents, checkout.p_cash_received_cents,
      false, reservation.snapshot);
    update pos_private.sales set reference = nullif(btrim(checkout.p_reference), ''), owner_slot = checkout.p_owner_slot
      where id = (receipt->>'id')::uuid returning * into strict sale;
    update pos_private.fiscal_reservations set outcome = p_status, sale_id = sale.id
      where operator_id = p_operator_id and request_id = p_request_id;
  else
    select * into strict sale from pos_private.sales where id = reservation.sale_id;
  end if;
  return jsonb_build_object('status', p_status, 'document', p_document, 'sale', jsonb_build_object(
    'id', sale.id, 'sale_number', sale.sale_number::text, 'owner_slot', sale.owner_slot,
    'reference', sale.reference, 'total_cents', sale.total_cents, 'change_cents', sale.change_cents
  ));
end;
$$;

create function public.pos_prepare_fiscal_test_sale(
  p_operator_id uuid, p_request_id uuid, p_point_of_sale integer, p_document_type integer,
  p_document_number integer, p_document_date date, p_checkout jsonb
)
returns jsonb language sql security invoker set search_path = ''
as $$
  select pos_private.prepare_fiscal_test_sale(p_operator_id, p_request_id, p_point_of_sale,
    p_document_type, p_document_number, p_document_date, p_checkout);
$$;

create function public.pos_settle_fiscal_test_sale(
  p_operator_id uuid, p_request_id uuid, p_status text, p_document jsonb
)
returns jsonb language sql security invoker set search_path = ''
as $$
  select pos_private.settle_fiscal_test_sale(p_operator_id, p_request_id, p_status, p_document);
$$;

revoke all on function
  public.pos_prepare_fiscal_test_sale(uuid, uuid, integer, integer, integer, date, jsonb),
  public.pos_settle_fiscal_test_sale(uuid, uuid, text, jsonb),
  pos_private.prepare_fiscal_test_sale(uuid, uuid, integer, integer, integer, date, jsonb),
  pos_private.settle_fiscal_test_sale(uuid, uuid, text, jsonb)
from public, anon, authenticated, service_role;
grant execute on function
  public.pos_prepare_fiscal_test_sale(uuid, uuid, integer, integer, integer, date, jsonb),
  public.pos_settle_fiscal_test_sale(uuid, uuid, text, jsonb),
  pos_private.prepare_fiscal_test_sale(uuid, uuid, integer, integer, integer, date, jsonb),
  pos_private.settle_fiscal_test_sale(uuid, uuid, text, jsonb)
to service_role;
