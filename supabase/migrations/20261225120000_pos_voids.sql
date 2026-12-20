-- Void a real sale (whole or by product) and a goods receipt.
-- Nothing is deleted: a sale keeps its record and gets its returns next to it; a receipt gets a void.

-- Sales -----------------------------------------------------------------------------------------

create table pos_private.sale_returns (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references pos_private.staff (user_id),
  request_id uuid not null,
  request jsonb not null,
  sale_id uuid not null references pos_private.sales (id),
  owner_slot smallint not null check (owner_slot between 1 and 3),
  reason text not null check (reason in ('charge_error', 'customer_return', 'exchange')),
  refund_cents bigint not null check (refund_cents >= 0),
  created_at timestamptz not null default now(),
  unique (operator_id, request_id)
);
create index sale_returns_sale_idx on pos_private.sale_returns (sale_id);

create table pos_private.sale_return_items (
  return_id uuid not null references pos_private.sale_returns (id),
  sale_id uuid not null,
  product_id uuid not null,
  line_number smallint not null,
  quantity_milli bigint not null check (quantity_milli > 0),
  amount_cents bigint not null check (amount_cents >= 0),
  -- Both null when the product does not go back to stock.
  before_milli bigint,
  after_milli bigint,
  check ((before_milli is null) = (after_milli is null) and (after_milli is null or after_milli = before_milli + quantity_milli)),
  primary key (return_id, product_id, line_number),
  foreign key (sale_id, product_id, line_number) references pos_private.sale_items (sale_id, product_id, line_number)
);
create index sale_return_items_sale_idx on pos_private.sale_return_items (sale_id, product_id, line_number);
create index sale_return_items_product_idx on pos_private.sale_return_items (product_id);

create table pos_private.sale_return_payments (
  return_id uuid not null references pos_private.sale_returns (id),
  method text not null check (method in ('cash', 'transfer', 'debit', 'credit', 'qr')),
  amount_cents bigint not null check (amount_cents >= 0),
  primary key (return_id, method)
);

alter table pos_private.sale_returns enable row level security;
alter table pos_private.sale_return_items enable row level security;
alter table pos_private.sale_return_payments enable row level security;
revoke all on pos_private.sale_returns, pos_private.sale_return_items, pos_private.sale_return_payments
  from public, anon, authenticated, service_role;

-- Amounts are always computed on everything returned so far, so several partial returns add up
-- to exactly what the customer paid. p_refund_cents is the amount the screen showed.
create function pos_private.return_real_sale(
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
    amount := case when given_milli + item.quantity_milli = line.quantity_milli then line.subtotal_cents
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

create function public.pos_return_real_sale(
  p_request_id uuid, p_sale_id uuid, p_owner_slot smallint, p_reason text, p_items jsonb, p_refund_cents bigint
)
returns jsonb
language sql security invoker set search_path = ''
as $$ select pos_private.return_real_sale(p_request_id, p_sale_id, p_owner_slot, p_reason, p_items, p_refund_cents); $$;

revoke all on function pos_private.return_real_sale(uuid, uuid, smallint, text, jsonb, bigint),
  public.pos_return_real_sale(uuid, uuid, smallint, text, jsonb, bigint) from public, anon, authenticated, service_role;
grant execute on function pos_private.return_real_sale(uuid, uuid, smallint, text, jsonb, bigint),
  public.pos_return_real_sale(uuid, uuid, smallint, text, jsonb, bigint) to authenticated;

-- Receipts --------------------------------------------------------------------------------------

create table pos_private.real_receipt_voids (
  receipt_id uuid primary key references pos_private.real_receipts (id),
  operator_id uuid not null references pos_private.staff (user_id),
  -- The document numbers are released so the receipt can be entered again correctly.
  documents text[] not null,
  created_at timestamptz not null default now()
);

create table pos_private.real_receipt_void_items (
  receipt_id uuid not null references pos_private.real_receipt_voids (receipt_id),
  product_id uuid not null references public.pos_products (id),
  quantity_milli bigint not null check (quantity_milli > 0),
  before_milli bigint not null,
  -- Null when the product goes back to not keeping stock.
  after_milli bigint check (after_milli = before_milli - quantity_milli),
  primary key (receipt_id, product_id)
);
create index real_receipt_void_items_product_idx on pos_private.real_receipt_void_items (product_id);

alter table pos_private.real_receipt_voids enable row level security;
alter table pos_private.real_receipt_void_items enable row level security;
revoke all on pos_private.real_receipt_voids, pos_private.real_receipt_void_items
  from public, anon, authenticated, service_role;

create view pos_private.active_real_receipts with (security_invoker = true) as
  select r.* from pos_private.real_receipts r
  where not exists (select from pos_private.real_receipt_voids v where v.receipt_id = r.id);
revoke all on pos_private.active_real_receipts from public, anon, authenticated, service_role;

create function pos_private.receipt_documents(p_receipt_id uuid)
returns text[]
language sql stable set search_path = ''
as $$
  select coalesce(
    (select v.documents from pos_private.real_receipt_voids v where v.receipt_id = p_receipt_id),
    (select array_agg(d.reference order by d.reference) from pos_private.real_receipt_documents d where d.receipt_id = p_receipt_id),
    '{}');
$$;
revoke all on function pos_private.receipt_documents(uuid) from public, anon, authenticated, service_role;

-- What the product had before each receipt. Receipts older than this migration did not keep the
-- last cost and margin: previous_kept is false for them and those two values are left alone.
alter table pos_private.real_receipt_items
  add column previous_kept boolean not null default false,
  add column last_cost_before_micros bigint,
  add column gain_before_basis_points bigint;

create function pos_private.keep_previous_receipt_values()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  select true, p.last_purchase_cost_micros, p.gain_basis_points
  into new.previous_kept, new.last_cost_before_micros, new.gain_before_basis_points
  from public.pos_products p where p.id = new.product_id;
  return new;
end;
$$;
revoke all on function pos_private.keep_previous_receipt_values() from public, anon, authenticated, service_role;

create trigger real_receipt_items_keep_previous_values
before insert on pos_private.real_receipt_items
for each row execute function pos_private.keep_previous_receipt_values();

-- Takes the goods out of stock and gives each product back the cost, margin and price it had,
-- unless something changed them afterwards (by hand or with another receipt).
create function pos_private.void_real_receipt(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  receipt pos_private.real_receipts%rowtype;
  item pos_private.real_receipt_items%rowtype;
  previous record;
  product public.pos_products%rowtype;
  restored public.pos_products%rowtype;
  has_later boolean;
begin
  perform pos_private.require_manager();
  select * into receipt from pos_private.real_receipts where id = p_id for update;
  if not found then
    raise exception 'No se encontró la recepción.' using errcode = 'P1501';
  end if;
  if exists (select from pos_private.real_receipt_voids where receipt_id = p_id) then
    return pos_private.real_receipt_result(p_id);
  end if;

  insert into pos_private.real_receipt_voids (receipt_id, operator_id, documents)
  values (p_id, auth.uid(), pos_private.receipt_documents(p_id));
  delete from pos_private.real_receipt_documents where receipt_id = p_id;

  perform 1 from public.pos_products p
  where p.id in (select i.product_id from pos_private.real_receipt_items i where i.receipt_id = p_id)
  order by p.id for update;

  -- Linked units go first: giving a pack its price back also sets the price of its unit.
  for item in
    select i.* from pos_private.real_receipt_items i where i.receipt_id = p_id
    order by exists (select from pos_private.product_pack_links l where l.pack_product_id = i.product_id), i.product_id
  loop
    select * into product from public.pos_products where id = item.product_id;
    restored := product;
    has_later := exists (
      select from pos_private.real_receipt_items i join pos_private.active_real_receipts r on r.id = i.receipt_id
      where i.product_id = item.product_id and (r.created_at, r.id) > (receipt.created_at, receipt.id));

    if product.stock_milli is not null and product.unit_type = item.unit_type then
      restored.stock_milli := product.stock_milli - item.quantity_milli;
      if item.before_milli is null
        and not exists (select from pos_private.real_receipt_items i join pos_private.active_real_receipts r on r.id = i.receipt_id
          where i.product_id = item.product_id)
        and not exists (select from pos_private.stock_adjustments a where a.product_id = item.product_id
          and a.created_at > receipt.created_at) then
        restored.stock_milli := null;
      end if;
      insert into pos_private.real_receipt_void_items (receipt_id, product_id, quantity_milli, before_milli, after_milli)
      values (p_id, item.product_id, item.quantity_milli, product.stock_milli, restored.stock_milli);
    end if;

    -- Walk back from this receipt. When the one before it is also void, its values are not valid either.
    if not has_later then
      for previous in
        select i.*, v.receipt_id is not null as voided
        from pos_private.real_receipt_items i
        join pos_private.real_receipts r on r.id = i.receipt_id
        left join pos_private.real_receipt_voids v on v.receipt_id = r.id
        where i.product_id = item.product_id and (r.created_at, r.id) <= (receipt.created_at, receipt.id)
        order by r.created_at desc, r.id desc
      loop
        exit when not previous.voided;
        if restored.price_cents = previous.price_after_cents and previous.price_before_cents is not null then
          restored.price_cents := previous.price_before_cents;
        end if;
        if restored.average_cost_micros = previous.average_after_micros and previous.average_before_micros is not null then
          restored.average_cost_micros := previous.average_before_micros;
        end if;
        if previous.previous_kept then
          if restored.last_purchase_cost_micros = previous.effective_cost_micros then
            restored.last_purchase_cost_micros := previous.last_cost_before_micros;
          end if;
          if restored.gain_basis_points = previous.gain_basis_points then
            restored.gain_basis_points := previous.gain_before_basis_points;
          end if;
        end if;
      end loop;
    end if;

    update public.pos_products set
      stock_milli = restored.stock_milli, price_cents = restored.price_cents,
      average_cost_micros = restored.average_cost_micros, last_purchase_cost_micros = restored.last_purchase_cost_micros,
      gain_basis_points = restored.gain_basis_points, active = active and restored.price_cents > 0, revision = revision + 1
    where id = item.product_id;
  end loop;
  return pos_private.real_receipt_result(p_id);
end;
$$;

create function public.pos_void_real_receipt(p_id uuid)
returns jsonb
language sql security invoker set search_path = ''
as $$ select pos_private.void_real_receipt(p_id); $$;

revoke all on function pos_private.void_real_receipt(uuid), public.pos_void_real_receipt(uuid)
  from public, anon, authenticated, service_role;
grant execute on function pos_private.void_real_receipt(uuid), public.pos_void_real_receipt(uuid) to authenticated;

-- Sales history: each product and payment says how much was already given back.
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

-- Stock history: products given back by customers and voided receipts.
create or replace function pos_private.real_stock_detail(p_id uuid,p_offset integer)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare
  product jsonb;
  history jsonb;
begin
  perform pos_private.require_manager();
  if p_id is null or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'No se pudo identificar el producto.' using errcode='22023';
  end if;
  select to_jsonb(p) into product from (
    select id,code,barcode,name,unit_type,active,price_cents,stock_milli,stock_min_milli
    from public.pos_products where id=p_id and not is_test
  ) p;
  if product is null then return null; end if;

  with movements as (
    select 'receipt:' || i.receipt_id::text as id, 'receipt' as kind, r.created_at, r.received_on,
      i.quantity_milli,i.before_milli,i.after_milli,r.supplier as reference,
      (select string_agg(d, ', ' order by d) from unnest(pos_private.receipt_documents(r.id)) d) as documents
    from pos_private.real_receipt_items i join pos_private.real_receipts r on r.id=i.receipt_id
    where i.product_id=p_id
    union all
    select 'sale:' || m.sale_id::text || ':' || m.line_number::text,'sale',s.created_at,null::date,
      m.quantity_milli,m.before_milli,m.after_milli,s.sale_number::text,null::text
    from pos_private.stock_movements m join pos_private.sales s on s.id=m.sale_id
    where m.product_id=p_id
    union all
    select 'adjustment:' || a.id::text,'adjustment',a.created_at,null::date,
      a.quantity_milli,a.before_milli,a.after_milli,a.reason,null::text
    from pos_private.stock_adjustments a where a.product_id=p_id
    union all
    select 'return:' || r.id::text || ':' || i.line_number::text,'return',r.created_at,null::date,
      i.quantity_milli,i.before_milli,i.after_milli,s.sale_number::text,null::text
    from pos_private.sale_return_items i join pos_private.sale_returns r on r.id=i.return_id
    join pos_private.sales s on s.id=r.sale_id
    where i.product_id=p_id and i.after_milli is not null
    union all
    select 'receipt_void:' || v.receipt_id::text,'receipt_void',v.created_at,r.received_on,
      -i.quantity_milli,i.before_milli,i.after_milli,r.supplier,array_to_string(v.documents, ', ')
    from pos_private.real_receipt_void_items i join pos_private.real_receipt_voids v on v.receipt_id=i.receipt_id
    join pos_private.real_receipts r on r.id=v.receipt_id
    where i.product_id=p_id
  ), page as (
    select * from movements order by created_at desc,id offset p_offset limit 26
  )
  select jsonb_build_object(
    'movements',coalesce((select jsonb_agg(to_jsonb(i) order by created_at desc,id)
      from (select * from page order by created_at desc,id limit 25) i), '[]'::jsonb),
    'has_more',(select count(*)=26 from page)
  ) into history;
  return jsonb_build_object('product',product) || history;
end;
$function$;

create or replace function pos_private.real_receipt_result(p_id uuid)
returns jsonb
language sql stable set search_path = ''
as $function$
  select jsonb_build_object(
    'id', r.id, 'supplier', r.supplier, 'received_on', r.received_on, 'document_type', r.document_type,
    'declared_total_cents', r.declared_total_cents, 'created_at', r.created_at,
    'documents', to_jsonb(pos_private.receipt_documents(r.id)),
    'voided_at', (select v.created_at from pos_private.real_receipt_voids v where v.receipt_id = r.id),
    'items', (select jsonb_agg(to_jsonb(i) - 'receipt_id' order by i.product_name, i.product_id) from pos_private.real_receipt_items i where i.receipt_id = r.id)
  )
  from pos_private.real_receipts r where r.id = p_id
$function$;

-- A voided receipt no longer counts for suppliers, products or their last purchases.
create or replace function pos_private.known_supplier_name(p_name text)
returns text
language sql stable security definer
set search_path = ''
as $function$
  select coalesce(
    (select r.supplier from pos_private.active_real_receipts r
      where pos_private.receipt_supplier_key(r.supplier) = pos_private.receipt_supplier_key(p_name)
      order by r.received_on desc, r.created_at desc limit 1),
    (select s.name from pos_private.real_suppliers s
      where s.supplier_key = pos_private.receipt_supplier_key(p_name)),
    (select p.usual_supplier from public.pos_products p
      where not p.is_test and p.usual_supplier is not null
        and pos_private.receipt_supplier_key(p.usual_supplier) = pos_private.receipt_supplier_key(p_name)
      order by p.usual_supplier limit 1));
$function$;

create or replace function pos_private.known_supplier_names()
returns table(supplier_key text, name text)
language sql stable security definer
set search_path = ''
as $function$
  select distinct on (pos_private.receipt_supplier_key(names.name))
    pos_private.receipt_supplier_key(names.name), names.name
  from (
    select r.supplier as name, 0 as source, r.received_on as seen, r.created_at from pos_private.active_real_receipts r
    union all
    select s.name, 1, null, null from pos_private.real_suppliers s
    union all
    select p.usual_supplier, 2, null, null from public.pos_products p where not p.is_test and p.usual_supplier is not null
  ) names
  where pos_private.receipt_supplier_key(names.name) <> ''
  order by pos_private.receipt_supplier_key(names.name), names.source, names.seen desc nulls last,
    names.created_at desc nulls last, names.name;
$function$;

create or replace function pos_private.real_supplier_list(p_query text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $function$
declare
  search_text text := translate(lower(btrim(coalesce(p_query, ''))), 'áéíóúüñ', 'aeiouun');
begin
  perform pos_private.require_manager();
  if length(search_text) > 150 then
    raise exception 'La búsqueda no es válida.' using errcode = '22023';
  end if;

  return coalesce((
    select jsonb_agg(row_data order by row_data->>'name')
    from (
      select jsonb_build_object(
        'name', known.name, 'legal_name', s.legal_name, 'cuit', s.cuit, 'phone', s.phone, 'email', s.email,
        'contact_name', s.contact_name, 'address', s.address, 'notes', s.notes, 'revision', s.revision,
        'receipt_count', (select count(*) from pos_private.active_real_receipts r
          where pos_private.receipt_supplier_key(r.supplier) = known.supplier_key),
        'last_received_on', (select max(r.received_on) from pos_private.active_real_receipts r
          where pos_private.receipt_supplier_key(r.supplier) = known.supplier_key),
        'product_count', (select count(*) from public.pos_products p
          where not p.is_test and pos_private.receipt_supplier_key(p.usual_supplier) = known.supplier_key)
      ) as row_data
      from pos_private.known_supplier_names() known
      left join pos_private.real_suppliers s on s.supplier_key = known.supplier_key
      where search_text = ''
        or strpos(translate(lower(known.name), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(translate(lower(s.legal_name), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(translate(lower(s.contact_name), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(s.cuit, regexp_replace(search_text, '[^0-9]', '', 'g')) > 0 and search_text ~ '[0-9]'
      limit 1000
    ) rows
  ), '[]'::jsonb);
end;
$function$;

create or replace function pos_private.real_product_details(p_id uuid)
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
    join pos_private.active_real_receipts r on r.id = i.receipt_id
    where i.product_id = p_id
    order by r.received_on desc, r.created_at desc
    limit 5
  ) last_receipts;

  return details || jsonb_build_object('linked_units', linked_units, 'receipts', receipts);
end;
$function$;
