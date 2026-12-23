-- Promociones: offers that Caja applies by itself while the ticket is loaded. Three kinds, each
-- for some products and/or whole rubros:
--   percent         a percentage off (10 % off the cheeses);
--   quantity_price  a special price from a quantity on (from 0,300 kg, $X per kg);
--   bundle          every N units of one product, one of them at a percentage off
--                   (3x2 is N = 3 at 100 %; the second unit at 50 % is N = 2 at 50 %).
-- They may be limited to some dates and some days of the week. A line takes only the promotion
-- that saves the most; the sale keeps its name and the discount, and stays the same if the
-- promotion changes afterwards.

create table pos_private.promotions (
  id uuid primary key,
  name text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  kind text not null check (kind in ('percent', 'quantity_price', 'bundle')),
  percent_bp integer,
  min_quantity_milli bigint,
  special_price_cents bigint,
  group_size integer,
  product_ids uuid[] not null default '{}',
  categories text[] not null default '{}',
  starts_on date,
  ends_on date,
  -- ISO days, 1 = Monday. Null: every day.
  weekdays smallint[],
  active boolean not null default true,
  revision integer not null default 1,
  created_by uuid not null references pos_private.staff (user_id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (cardinality(product_ids) + cardinality(categories) between 1 and 500),
  check (ends_on is null or starts_on is null or ends_on >= starts_on),
  check (weekdays is null or (cardinality(weekdays) between 1 and 7 and weekdays <@ '{1,2,3,4,5,6,7}'::smallint[])),
  check (case kind
    when 'percent' then percent_bp between 1 and 9999 and min_quantity_milli is null
      and special_price_cents is null and group_size is null
    when 'quantity_price' then min_quantity_milli between 1 and 1000000000 and special_price_cents between 1 and 9007199254740991
      and percent_bp is null and group_size is null
    when 'bundle' then group_size between 2 and 20 and percent_bp between 1 and 10000
      and min_quantity_milli is null and special_price_cents is null
  end)
);

alter table pos_private.promotions enable row level security;
revoke all on pos_private.promotions from public, anon, authenticated, service_role;

alter table pos_private.sale_items
  add column discount_cents bigint not null default 0 check (discount_cents >= 0),
  add column promotion_id uuid references pos_private.promotions (id),
  add column promotion_name text;
create index sale_items_promotion_idx on pos_private.sale_items (promotion_id) where promotion_id is not null;

-- The promotion that saves the most on one line, at a moment in the shop's time zone. The screen
-- repeats exactly this arithmetic (promotionModel.js). A line always keeps at least one cent.
create function pos_private.best_promotion(
  p_product_id uuid, p_category text, p_unit_type text, p_quantity_milli bigint, p_price_cents bigint, p_at timestamptz
)
returns table (promotion_id uuid, promotion_name text, discount_cents bigint)
language sql stable security definer set search_path = ''
as $$
  with line as (
    select (p_at at time zone 'America/Argentina/Buenos_Aires')::date as day,
      div(p_quantity_milli::numeric * p_price_cents + 500, 1000) as gross
  ), offered as (
    select p.id, p.name, line.gross, case p.kind
      when 'percent' then div(line.gross * p.percent_bp + 5000, 10000)
      when 'quantity_price' then case when p_quantity_milli >= p.min_quantity_milli and p.special_price_cents < p_price_cents
        then line.gross - div(p_quantity_milli::numeric * p.special_price_cents + 500, 1000) else 0 end
      when 'bundle' then case when p_unit_type = 'unit'
        then div(div(p_quantity_milli, 1000 * p.group_size)::numeric * p_price_cents * p.percent_bp + 5000, 10000) else 0 end
    end as saving
    from pos_private.promotions p, line
    where p.active and p_unit_type in ('unit', 'kg')
      and (p_product_id = any (p.product_ids) or p_category = any (p.categories))
      and (p.starts_on is null or p.starts_on <= line.day) and (p.ends_on is null or p.ends_on >= line.day)
      and (p.weekdays is null or extract(isodow from line.day)::smallint = any (p.weekdays))
  )
  select id, name, least(saving, gross - 1)::bigint
  from offered where saving > 0 and gross > 1
  order by least(saving, gross - 1) desc, name, id
  limit 1;
$$;

-- What Caja needs to apply the promotions, also without connection: each one with the products
-- it covers (rubros already expanded). Expired ones are left out.
create function pos_private.cashier_promotions()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform pos_private.require_staff();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'kind', p.kind, 'percent_bp', p.percent_bp,
      'min_quantity_milli', p.min_quantity_milli, 'special_price_cents', p.special_price_cents,
      'group_size', p.group_size, 'starts_on', p.starts_on, 'ends_on', p.ends_on, 'weekdays', p.weekdays,
      'product_ids', (select coalesce(jsonb_agg(pr.id), '[]'::jsonb) from public.pos_products pr
        where not pr.is_test and pr.active and pr.unit_type in ('unit', 'kg')
          and (pr.id = any (p.product_ids) or pr.category = any (p.categories)))
    ) order by p.name, p.id)
    from pos_private.promotions p
    where p.active and (p.ends_on is null or p.ends_on >= (now() at time zone 'America/Argentina/Buenos_Aires')::date)
  ), '[]'::jsonb);
end;
$$;

create function pos_private.promotion_json(p pos_private.promotions)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'kind', p.kind, 'percent_bp', p.percent_bp,
    'min_quantity_milli', p.min_quantity_milli, 'special_price_cents', p.special_price_cents,
    'group_size', p.group_size, 'categories', to_jsonb(p.categories),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'name', pr.name, 'unit_type', pr.unit_type,
      'price_cents', pr.price_cents) order by pr.name, pr.id), '[]'::jsonb)
      from public.pos_products pr where pr.id = any (p.product_ids)),
    'starts_on', p.starts_on, 'ends_on', p.ends_on, 'weekdays', to_jsonb(p.weekdays),
    'active', p.active, 'revision', p.revision,
    'sold_lines', (select count(*) from pos_private.sale_items i where i.promotion_id = p.id),
    'discount_cents', (select coalesce(sum(i.discount_cents), 0) from pos_private.sale_items i where i.promotion_id = p.id)
  );
$$;

create function pos_private.promotions_list()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform pos_private.require_manager();
  return coalesce((select jsonb_agg(pos_private.promotion_json(p) order by p.active desc, p.name, p.id)
    from pos_private.promotions p), '[]'::jsonb);
end;
$$;

-- Creates (p_revision null, with the id the screen chose: a repeat is harmless) or changes one.
create function pos_private.save_promotion(p_id uuid, p_revision integer, p_form jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  saved pos_private.promotions%rowtype;
  form record;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'La promoción está incompleta.' using errcode = '22023';
  end if;
  begin
    select * into strict form from jsonb_to_record(p_form) as f(
      name text, kind text, percent_bp integer, min_quantity_milli bigint, special_price_cents bigint, group_size integer,
      product_ids uuid[], categories text[], starts_on date, ends_on date, weekdays smallint[], active boolean);
  exception when others then
    raise exception 'La promoción está incompleta.' using errcode = '22023';
  end;
  form.name := btrim(form.name);
  -- Only the figures of the chosen kind are kept.
  if form.kind is distinct from 'percent' and form.kind is distinct from 'bundle' then form.percent_bp := null; end if;
  if form.kind is distinct from 'quantity_price' then form.min_quantity_milli := null; form.special_price_cents := null; end if;
  if form.kind is distinct from 'bundle' then form.group_size := null; end if;
  form.categories := coalesce((select array_agg(distinct btrim(c)) from unnest(form.categories) c where btrim(c) <> ''), '{}');
  form.product_ids := coalesce((select array_agg(distinct x) from unnest(form.product_ids) x where x is not null), '{}');
  form.weekdays := (select array_agg(distinct d order by d) from unnest(form.weekdays) d);
  if exists (select from unnest(form.product_ids) x
      where not exists (select from public.pos_products pr where pr.id = x and not pr.is_test and pr.unit_type in ('unit', 'kg'))) then
    raise exception 'Un producto de la promoción no se puede usar.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('promotion:' || p_id::text, 0));
  select * into saved from pos_private.promotions where id = p_id;
  if p_revision is null and found then
    -- The same creation sent again.
    if (saved.name, saved.kind, saved.percent_bp, saved.min_quantity_milli, saved.special_price_cents, saved.group_size,
        saved.product_ids, saved.categories, saved.starts_on, saved.ends_on, saved.weekdays, saved.active)
      is distinct from (form.name, form.kind, form.percent_bp, form.min_quantity_milli, form.special_price_cents, form.group_size,
        form.product_ids, form.categories, form.starts_on, form.ends_on, form.weekdays, coalesce(form.active, true)) then
      raise exception 'La solicitud ya identifica otra promoción.' using errcode = '23505';
    end if;
    return pos_private.promotion_json(saved);
  end if;
  if p_revision is not null and (not found or saved.revision <> p_revision) then
    raise exception 'La promoción cambió en otra pantalla. Volvé a abrirla.' using errcode = 'P1701';
  end if;

  begin
    if p_revision is null then
      insert into pos_private.promotions (id, name, kind, percent_bp, min_quantity_milli, special_price_cents, group_size,
        product_ids, categories, starts_on, ends_on, weekdays, active, created_by)
      values (p_id, form.name, form.kind, form.percent_bp, form.min_quantity_milli, form.special_price_cents, form.group_size,
        form.product_ids, form.categories, form.starts_on, form.ends_on, form.weekdays, coalesce(form.active, true), actor)
      returning * into saved;
    else
      update pos_private.promotions set name = form.name, kind = form.kind, percent_bp = form.percent_bp,
        min_quantity_milli = form.min_quantity_milli, special_price_cents = form.special_price_cents,
        group_size = form.group_size, product_ids = form.product_ids, categories = form.categories,
        starts_on = form.starts_on, ends_on = form.ends_on, weekdays = form.weekdays,
        active = coalesce(form.active, true), revision = revision + 1, updated_at = now()
      where id = p_id returning * into saved;
    end if;
  exception when check_violation or not_null_violation then
    raise exception 'Revisá los datos de la promoción.' using errcode = '22023';
  end;
  return pos_private.promotion_json(saved);
end;
$$;

create function public.pos_cashier_promotions()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.cashier_promotions(); $$;

create function public.pos_promotions()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.promotions_list(); $$;

create function public.pos_save_promotion(p_id uuid, p_revision integer, p_form jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.save_promotion(p_id, p_revision, p_form); $$;

revoke all on function
  pos_private.best_promotion(uuid, text, text, bigint, bigint, timestamptz),
  pos_private.cashier_promotions(), pos_private.promotion_json(pos_private.promotions),
  pos_private.promotions_list(), pos_private.save_promotion(uuid, integer, jsonb),
  public.pos_cashier_promotions(), public.pos_promotions(), public.pos_save_promotion(uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function
  pos_private.cashier_promotions(), pos_private.promotions_list(), pos_private.save_promotion(uuid, integer, jsonb),
  public.pos_cashier_promotions(), public.pos_promotions(), public.pos_save_promotion(uuid, integer, jsonb)
  to authenticated;

-- Checkout, returns and history learn about the discount of each line. Everything else in these
-- functions stays as it was.

create or replace function pos_private.process_catalog_sale(
  actor uuid, p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint,
  p_validate_only boolean, p_approved_quote jsonb, p_test boolean,
  p_already_charged boolean default false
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
  line_discount bigint;
  promo_id uuid;
  promo_name text;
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
        product_id uuid, quantity_milli bigint, price_cents bigint, stock_ack_milli bigint, variable_amount_cents bigint,
        discount_cents bigint, promotion_id uuid
      )) with ordinality as item(product_id, quantity_milli, price_cents, stock_ack_milli, variable_amount_cents,
        discount_cents, promotion_id, position)
      order by product_id, line_number
    loop
      select * into product from public.pos_products
        where id = entry.product_id and is_test = p_test
          and (p_already_charged or (active
            and (p_test or unit_type = 'variable' or (unit_type in ('unit', 'kg') and price_cents > 0)))) for update;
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
        if p_already_charged then
          if entry.variable_amount_cents is not null or entry.price_cents is null or entry.price_cents not between 1 and max_safe then
            raise exception 'Revisá los importes de la venta.' using errcode = '22023';
          end if;
        elsif entry.variable_amount_cents is not null or entry.price_cents is distinct from product.price_cents then
          raise exception 'Cambió el precio de un producto. Revisá el ticket.' using errcode = 'P1001';
        end if;
        line_price := entry.price_cents;
      end if;
      if not p_already_charged and product.stock_milli < entry.quantity_milli and entry.stock_ack_milli is distinct from product.stock_milli then
        raise exception 'Hay stock insuficiente. Revisá y confirmá las cantidades.' using errcode = 'P1002';
      end if;
      if product.stock_milli - entry.quantity_milli < -max_safe then
        raise exception 'La existencia quedaría fuera de rango.' using errcode = '22023';
      end if;

      line_cents := div(entry.quantity_milli::numeric * line_price + 500, 1000);
      -- Promotions: the database picks the same one the screen showed, or the sale shows it again.
      -- A sale charged without connection keeps the discount already given to the customer.
      line_discount := 0;
      promo_id := null;
      promo_name := null;
      if product.unit_type = 'variable' or p_test then
        if coalesce(entry.discount_cents, 0) <> 0 or entry.promotion_id is not null then
          raise exception 'Revisá los importes de la venta.' using errcode = '22023';
        end if;
      elsif p_already_charged then
        line_discount := coalesce(entry.discount_cents, 0);
        if line_discount <> 0 and (line_discount not between 1 and line_cents - 1 or entry.promotion_id is null) then
          raise exception 'Revisá los importes de la venta.' using errcode = '22023';
        end if;
        if line_discount <> 0 then
          select p.id, p.name into promo_id, promo_name from pos_private.promotions p where p.id = entry.promotion_id;
        end if;
      else
        select b.promotion_id, b.promotion_name, b.discount_cents into promo_id, promo_name, line_discount
          from pos_private.best_promotion(product.id, product.category, product.unit_type, entry.quantity_milli, line_price, now()) b;
        line_discount := coalesce(line_discount, 0);
        if line_discount <> coalesce(entry.discount_cents, 0) then
          raise exception 'Cambió una promoción. Revisá el ticket.' using errcode = 'P1001';
        end if;
      end if;
      line_cents := line_cents - line_discount;
      subtotal := subtotal + line_cents;
      if subtotal > max_safe then
        raise exception 'El subtotal está fuera de rango.' using errcode = '22023';
      end if;
      snapshots := snapshots || jsonb_build_array(jsonb_build_object(
        'product_id', product.id, 'code', product.code, 'barcode', product.barcode, 'name', product.name,
        'unit_type', product.unit_type, 'quantity_milli', entry.quantity_milli,
        'price_cents', line_price, 'line_number', entry.line_number,
        'average_cost_micros', product.average_cost_micros, 'subtotal_cents', line_cents,
        'discount_cents', line_discount, 'promotion_id', promo_id, 'promotion_name', promo_name,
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
    price_cents bigint, average_cost_micros bigint, subtotal_cents bigint, stock_milli bigint, stock_ack_milli bigint, line_number integer,
    discount_cents bigint, promotion_id uuid, promotion_name text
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
      sale_id, product_id, code, barcode, name, unit_type, quantity_milli, price_cents, average_cost_micros, subtotal_cents, is_test, line_number,
      discount_cents, promotion_id, promotion_name
    ) values (
      sale.id, entry.product_id, entry.code, entry.barcode, entry.name, entry.unit_type, entry.quantity_milli,
      entry.price_cents, entry.average_cost_micros, entry.subtotal_cents, p_test, entry.line_number,
      coalesce(entry.discount_cents, 0), entry.promotion_id, entry.promotion_name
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

create or replace function pos_private.return_real_sale(
  p_request_id uuid, p_sale_id uuid, p_owner_slot smallint, p_reason text, p_items jsonb, p_refund_cents bigint
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  v_request jsonb := jsonb_build_object('sale_id', p_sale_id, 'owner_slot', p_owner_slot, 'reason', p_reason,
    'items', p_items, 'refund_cents', p_refund_cents);
  sale pos_private.sales%rowtype;
  saved pos_private.sale_returns%rowtype;
  item record;
  line pos_private.sale_items%rowtype;
  product public.pos_products%rowtype;
  payment record;
  given_milli bigint;
  given_cents bigint;
  amount bigint;
  restock boolean;
  returned_cents numeric;
  refunded bigint;
  refund_total bigint := 0;
begin
  if actor is null or not pos_private.is_staff() then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  if p_request_id is null or p_sale_id is null or p_owner_slot is null or p_owner_slot not between 1 and 3
    or p_reason is null or p_reason not in ('charge_error', 'customer_return', 'exchange') or p_refund_cents is null
    or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'La anulación está incompleta.' using errcode = '22023';
  end if;

  select * into sale from pos_private.sales where id = p_sale_id for update;
  if not found or not exists (select from pos_private.sale_items i where i.sale_id = p_sale_id)
    or exists (select from pos_private.sale_items i where i.sale_id = p_sale_id and i.is_test) then
    raise exception 'No se encontró la venta.' using errcode = 'P1501';
  end if;
  select * into saved from pos_private.sale_returns where operator_id = actor and request_id = p_request_id;
  if found then
    if saved.request is distinct from v_request then
      raise exception 'La solicitud identifica otra anulación.' using errcode = '23505';
    end if;
    return jsonb_build_object('id', saved.id, 'refund_cents', saved.refund_cents);
  end if;
  if exists (select from pos_private.fiscal_reservations f where f.outcome is distinct from 'rejected'
    and (f.sale_id = sale.id or (f.operator_id = sale.operator_id and f.request_id = sale.request_id))) then
    raise exception 'Una venta con factura electrónica se anula con una nota de crédito.' using errcode = 'P1502';
  end if;

  insert into pos_private.sale_returns (operator_id, request_id, request, sale_id, owner_slot, reason, refund_cents)
  values (actor, p_request_id, v_request, p_sale_id, p_owner_slot, p_reason, p_refund_cents)
  returning * into saved;

  for item in
    select * from jsonb_to_recordset(p_items) as i(product_id uuid, line_number smallint, quantity_milli bigint)
    order by product_id, line_number
  loop
    select * into line from pos_private.sale_items i
    where i.sale_id = p_sale_id and i.product_id = item.product_id and i.line_number = item.line_number;
    if not found then
      raise exception 'Un producto no pertenece a la venta.' using errcode = '22023';
    end if;
    select coalesce(sum(r.quantity_milli), 0), coalesce(sum(r.amount_cents), 0) into given_milli, given_cents
    from pos_private.sale_return_items r
    where r.sale_id = p_sale_id and r.product_id = item.product_id and r.line_number = item.line_number;
    if item.quantity_milli is null or item.quantity_milli <= 0
      or (line.unit_type = 'unit' and item.quantity_milli % 1000 <> 0)
      or (line.unit_type = 'variable' and item.quantity_milli <> line.quantity_milli) then
      raise exception 'Revisá la cantidad que se devuelve.' using errcode = '22023';
    end if;
    if given_milli + item.quantity_milli > line.quantity_milli then
      raise exception 'Ese producto ya se devolvió.' using errcode = 'P1503';
    end if;
    -- A line with a promotion gives back its share of what was charged, not the list price.
    amount := case when given_milli + item.quantity_milli = line.quantity_milli then line.subtotal_cents
      when line.discount_cents > 0 then div(2 * (given_milli + item.quantity_milli)::numeric * line.subtotal_cents
        + line.quantity_milli, 2 * line.quantity_milli)::bigint
      else least(line.subtotal_cents,
        div((given_milli + item.quantity_milli)::numeric * line.price_cents + 500, 1000))::bigint end - given_cents;

    -- It goes back to stock only if the sale took it out and the product still keeps stock the same way.
    select * into product from public.pos_products p where p.id = item.product_id for update;
    restock := product.stock_milli is not null and product.unit_type = line.unit_type
      and exists (select from pos_private.stock_movements m where m.sale_id = p_sale_id and m.product_id = item.product_id);
    if restock then
      update public.pos_products set stock_milli = stock_milli + item.quantity_milli where id = product.id;
    end if;
    insert into pos_private.sale_return_items (
      return_id, sale_id, product_id, line_number, quantity_milli, amount_cents, before_milli, after_milli
    ) values (
      saved.id, p_sale_id, item.product_id, item.line_number, item.quantity_milli, amount,
      case when restock then product.stock_milli end, case when restock then product.stock_milli + item.quantity_milli end
    );
  end loop;

  -- Discounts and surcharges were spread over the whole sale, so each payment method gives back
  -- the same share of what it received.
  select sum(r.amount_cents) into returned_cents from pos_private.sale_return_items r where r.sale_id = p_sale_id;
  for payment in select p.method, p.payable_cents from pos_private.sale_payments p where p.sale_id = p_sale_id loop
    select coalesce(sum(rp.amount_cents), 0) into refunded
    from pos_private.sale_return_payments rp join pos_private.sale_returns r on r.id = rp.return_id
    where r.sale_id = p_sale_id and rp.method = payment.method;
    amount := case when sale.subtotal_cents = 0 then 0
      else div(2 * payment.payable_cents * returned_cents + sale.subtotal_cents, 2 * sale.subtotal_cents) end - refunded;
    insert into pos_private.sale_return_payments (return_id, method, amount_cents) values (saved.id, payment.method, amount);
    refund_total := refund_total + amount;
  end loop;
  if refund_total <> p_refund_cents then
    raise exception 'La venta cambió. Volvé a abrirla.' using errcode = 'P1503';
  end if;
  return jsonb_build_object('id', saved.id, 'refund_cents', refund_total);
end;
$$;

create or replace function pos_private.catalog_sale_history(p_query text, p_test boolean)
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
          'product_id', i.product_id, 'line_number', i.line_number,
          'code', i.code, 'name', i.name, 'unit_type', i.unit_type, 'quantity_milli', i.quantity_milli,
          'price_cents', i.price_cents, 'subtotal_cents', i.subtotal_cents,
          'discount_cents', i.discount_cents, 'promotion_name', i.promotion_name,
          'returned_milli', coalesce(given_back.quantity_milli, 0), 'returned_cents', coalesce(given_back.amount_cents, 0)
        ) order by i.name, i.code, i.line_number)
        from pos_private.sale_items i
        left join lateral (
          select sum(r.quantity_milli)::bigint as quantity_milli, sum(r.amount_cents)::bigint as amount_cents
          from pos_private.sale_return_items r
          where r.sale_id = i.sale_id and r.product_id = i.product_id and r.line_number = i.line_number
        ) given_back on true
        where i.sale_id = s.id
      ),
      'payments', (
        select jsonb_agg(jsonb_build_object('method', p.method, 'payable_cents', p.payable_cents,
          'refunded_cents', (select coalesce(sum(rp.amount_cents), 0)::bigint
            from pos_private.sale_return_payments rp join pos_private.sale_returns r on r.id = rp.return_id
            where r.sale_id = s.id and rp.method = p.method)
        ) order by p.method)
        from pos_private.sale_payments p where p.sale_id = s.id
      ),
      'returns', coalesce((
        select jsonb_agg(jsonb_build_object('id', r.id, 'created_at', r.created_at, 'owner_slot', r.owner_slot,
          'reason', r.reason, 'refund_cents', r.refund_cents) order by r.created_at, r.id)
        from pos_private.sale_returns r where r.sale_id = s.id
      ), '[]'::jsonb)
    ) order by s.created_at desc, s.sale_number desc), '[]'::jsonb)
    from recent s
  );
end;
$$;
