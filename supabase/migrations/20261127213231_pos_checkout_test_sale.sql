create schema pos_private;
revoke all on schema pos_private from public, anon, authenticated;
grant usage on schema pos_private to authenticated;

create table pos_private.staff (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table public.pos_products (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (length(btrim(code)) between 1 and 80),
  barcode text unique check (length(btrim(barcode)) between 1 and 80),
  name text not null check (length(btrim(name)) between 1 and 150),
  unit_type text not null check (unit_type in ('unit', 'kg')),
  price_cents bigint not null check (price_cents between 0 and 9007199254740991),
  stock_milli bigint check (stock_milli between -9007199254740991 and 9007199254740991),
  average_cost_micros bigint not null default 0 check (average_cost_micros between 0 and 9007199254740991),
  active boolean not null default true,
  check (unit_type <> 'unit' or stock_milli % 1000 = 0)
);

create table pos_private.sales (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null,
  request_id uuid not null,
  request_body jsonb not null,
  subtotal_cents bigint not null,
  total_cents bigint not null,
  cash_received_cents bigint,
  change_cents bigint,
  created_at timestamptz not null default now(),
  unique (operator_id, request_id)
);

create table pos_private.sale_items (
  sale_id uuid not null references pos_private.sales(id),
  product_id uuid not null references public.pos_products(id),
  code text not null,
  barcode text,
  name text not null,
  unit_type text not null,
  quantity_milli bigint not null check (quantity_milli > 0),
  price_cents bigint not null check (price_cents >= 0),
  average_cost_micros bigint not null,
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  primary key (sale_id, product_id)
);

create index pos_sale_items_product_id_idx on pos_private.sale_items(product_id);

create table pos_private.sale_payments (
  sale_id uuid not null references pos_private.sales(id),
  method text not null check (method in ('cash', 'transfer', 'debit', 'credit', 'qr')),
  base_cents bigint not null check (base_cents > 0),
  adjustment_cents bigint not null,
  payable_cents bigint generated always as (base_cents + adjustment_cents) stored,
  primary key (sale_id, method)
);

create table pos_private.stock_movements (
  sale_id uuid not null,
  product_id uuid not null,
  quantity_milli bigint not null check (quantity_milli < 0),
  before_milli bigint not null,
  after_milli bigint not null,
  check (after_milli = before_milli + quantity_milli),
  primary key (sale_id, product_id),
  foreign key (sale_id, product_id) references pos_private.sale_items(sale_id, product_id)
);

alter table public.pos_products enable row level security;
alter table pos_private.staff enable row level security;
alter table pos_private.sales enable row level security;
alter table pos_private.sale_items enable row level security;
alter table pos_private.sale_payments enable row level security;
alter table pos_private.stock_movements enable row level security;

revoke all on all tables in schema pos_private from public, anon, authenticated;
revoke all on public.pos_products from public, anon, authenticated;
grant select (id, code, barcode, name, unit_type, price_cents, stock_milli, active)
  on public.pos_products to authenticated;

create function pos_private.is_staff()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from pos_private.staff where user_id = auth.uid());
$$;

revoke all on function pos_private.is_staff() from public, anon, authenticated;
grant execute on function pos_private.is_staff() to authenticated;

create policy pos_products_staff_read on public.pos_products
for select to authenticated using (active and starts_with(code, 'TEST-') and (select pos_private.is_staff()));

create function pos_private.payment_plan(
  p_subtotal bigint, p_first text, p_second text, p_first_base bigint
)
returns table (method text, base_cents bigint, adjustment_cents bigint)
language sql immutable set search_path = ''
as $$
  with parts(method, base_cents) as (
    select p_first, coalesce(p_first_base, p_subtotal)
    union all
    select p_second, p_subtotal - p_first_base where p_second is not null
  )
  select method, base_cents, case
    when method = 'credit' then (base_cents + 5) / 10
    when method in ('cash', 'transfer')
      and sum(base_cents) filter (where method in ('cash', 'transfer')) over () >= 4000000
      then -((base_cents + 5) / 10)
    else 0
  end
  from parts;
$$;

create function pos_private.checkout_test_sale(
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
      where id = entry.product_id and active and starts_with(code, 'TEST-') for update;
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
      sale_id, product_id, code, barcode, name, unit_type, quantity_milli, price_cents, average_cost_micros, subtotal_cents
    ) values (
      sale.id, entry.product_id, entry.code, entry.barcode, entry.name, entry.unit_type, entry.quantity_milli,
      entry.price_cents, entry.average_cost_micros, entry.subtotal_cents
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

create function public.pos_checkout_test_sale(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text default null, p_first_base_cents bigint default null, p_cash_received_cents bigint default null
)
returns jsonb
language sql security invoker set search_path = ''
as $$
  select pos_private.checkout_test_sale(
    p_request_id, p_items, p_subtotal_cents, p_first_method, p_second_method, p_first_base_cents, p_cash_received_cents
  );
$$;

revoke all on function pos_private.payment_plan(bigint, text, text, bigint) from public, anon, authenticated;
revoke all on function pos_private.checkout_test_sale(uuid, jsonb, bigint, text, text, bigint, bigint)
  from public, anon, authenticated;
revoke all on function public.pos_checkout_test_sale(uuid, jsonb, bigint, text, text, bigint, bigint)
  from public, anon, authenticated;
grant execute on function pos_private.checkout_test_sale(uuid, jsonb, bigint, text, text, bigint, bigint) to authenticated;
grant execute on function public.pos_checkout_test_sale(uuid, jsonb, bigint, text, text, bigint, bigint) to authenticated;
