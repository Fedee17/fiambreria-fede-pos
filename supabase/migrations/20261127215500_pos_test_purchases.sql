create table pos_private.purchases (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null,
  request_id uuid not null,
  request_body jsonb not null,
  supplier_id uuid not null references pos_private.suppliers(id),
  supplier_name text not null,
  document_type text not null,
  document_identity text not null,
  document_date date not null,
  total_cents bigint not null check (total_cents between 0 and 9007199254740991),
  declared_total_cents bigint check (declared_total_cents = total_cents),
  note text,
  created_at timestamptz not null default now(),
  unique (operator_id, request_id),
  unique (supplier_id, document_type, document_identity)
);

create table pos_private.purchase_items (
  purchase_id uuid not null references pos_private.purchases(id),
  product_id uuid not null references public.pos_products(id),
  product_code text not null,
  product_name text not null,
  unit_type text not null,
  quantity_milli bigint not null check (quantity_milli > 0),
  invoice_cost_micros bigint not null check (invoice_cost_micros >= 0),
  discount_cents bigint not null check (discount_cents >= 0),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  effective_cost_micros bigint not null check (effective_cost_micros >= 0),
  gain_basis_points bigint not null check (gain_basis_points >= 0),
  price_before_cents bigint not null,
  price_after_cents bigint not null,
  average_before_micros bigint not null,
  average_after_micros bigint not null,
  primary key (purchase_id, product_id)
);

create index pos_purchase_items_product_id_idx on pos_private.purchase_items(product_id);

create table pos_private.purchase_stock_movements (
  purchase_id uuid not null,
  product_id uuid not null,
  quantity_milli bigint not null check (quantity_milli > 0),
  before_milli bigint not null,
  after_milli bigint not null,
  check (after_milli = before_milli + quantity_milli),
  primary key (purchase_id, product_id),
  foreign key (purchase_id, product_id) references pos_private.purchase_items(purchase_id, product_id)
);

alter table pos_private.purchases enable row level security;
alter table pos_private.purchase_items enable row level security;
alter table pos_private.purchase_stock_movements enable row level security;
revoke all on pos_private.purchases, pos_private.purchase_items, pos_private.purchase_stock_movements
  from public, anon, authenticated;

create function pos_private.purchase_document_identity(p_type text, p_point text, p_number text, p_reference text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  point_digits text;
  number_digits text;
  reference text;
begin
  if p_type in ('invoice_a', 'invoice_b', 'invoice_c', 'invoice_m', 'ticket_invoice') then
    point_digits := regexp_replace(p_point, '[^0-9]', '', 'g');
    number_digits := regexp_replace(p_number, '[^0-9]', '', 'g');
    if point_digits is null or length(point_digits) not between 1 and 5
      or number_digits is null or length(number_digits) not between 1 and 8 then
      raise exception 'Revisá el punto de venta y el número del comprobante.' using errcode = '22023';
    end if;
    return lpad(point_digits, 5, '0') || '-' || lpad(number_digits, 8, '0');
  end if;
  if p_type in ('delivery_note', 'other') then
    reference := btrim(regexp_replace(p_reference, '[[:space:]]+', ' ', 'g'));
    if reference is null or length(reference) not between 1 and 80 then
      raise exception 'Ingresá una referencia de hasta 80 caracteres.' using errcode = '22023';
    end if;
    return upper(reference);
  end if;
  raise exception 'Elegí un tipo de comprobante válido.' using errcode = '22023';
end;
$$;

create function pos_private.confirm_test_purchase(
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
      where id = entry.product_id and active and starts_with(code, 'TEST-') for update;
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

create function pos_private.test_purchases()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform pos_private.require_manager();
  return coalesce((
    select jsonb_agg(to_jsonb(h) order by h.created_at desc, h.id) from (
      select p.id, p.supplier_name, p.document_type, p.document_identity, p.document_date, p.total_cents, p.created_at,
        (select jsonb_agg(to_jsonb(i) - 'purchase_id' order by i.product_name, i.product_id)
          from pos_private.purchase_items i where i.purchase_id = p.id) as items
      from pos_private.purchases p order by p.created_at desc, p.id limit 30
    ) h
  ), '[]');
end;
$$;

create function public.pos_confirm_test_purchase(
  p_request_id uuid, p_supplier_id uuid, p_document jsonb, p_items jsonb,
  p_total_cents bigint, p_declared_cents bigint default null, p_note text default null
)
returns jsonb language sql security invoker set search_path = ''
as $$
  select pos_private.confirm_test_purchase(
    p_request_id, p_supplier_id, p_document, p_items, p_total_cents, p_declared_cents, p_note
  );
$$;

create function public.pos_test_purchases()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.test_purchases(); $$;

revoke all on function pos_private.purchase_document_identity(text, text, text, text),
  pos_private.confirm_test_purchase(uuid, uuid, jsonb, jsonb, bigint, bigint, text),
  pos_private.test_purchases(), public.pos_confirm_test_purchase(uuid, uuid, jsonb, jsonb, bigint, bigint, text),
  public.pos_test_purchases() from public, anon, authenticated;
grant execute on function pos_private.confirm_test_purchase(uuid, uuid, jsonb, jsonb, bigint, bigint, text),
  pos_private.test_purchases(), public.pos_confirm_test_purchase(uuid, uuid, jsonb, jsonb, bigint, bigint, text),
  public.pos_test_purchases() to authenticated;
