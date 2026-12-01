create table pos_private.stock_adjustments (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null,
  request_id uuid not null,
  product_id uuid not null references public.pos_products(id),
  product_code text not null,
  product_name text not null,
  unit_type text not null,
  adjustment_type text not null,
  quantity_milli bigint not null check (quantity_milli <> 0),
  before_milli bigint not null,
  after_milli bigint not null,
  reason text not null check (length(btrim(reason)) between 1 and 300),
  average_cost_micros bigint not null,
  created_at timestamptz not null default now(),
  unique (operator_id, request_id),
  check (after_milli = before_milli + quantity_milli)
);

create index pos_stock_adjustments_product_id_idx on pos_private.stock_adjustments(product_id);
create index pos_sale_stock_movements_product_id_idx on pos_private.stock_movements(product_id);
create index pos_purchase_stock_movements_product_id_idx on pos_private.purchase_stock_movements(product_id);

alter table pos_private.stock_adjustments enable row level security;
revoke all on pos_private.stock_adjustments from public, anon, authenticated;

create function pos_private.adjust_test_stock(p_request_id uuid, p_product_id uuid, p_quantity_milli bigint, p_reason text, p_type text)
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

  select * into product from public.pos_products where id = p_product_id and starts_with(code, 'TEST-') for update;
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

create function pos_private.test_stock_history(p_product_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform pos_private.require_manager();
  return coalesce((
    select jsonb_agg(to_jsonb(h) order by h.created_at desc, h.source, h.source_id, h.product_id)
    from (
      select * from (
        select 'sale' as source, s.id as source_id, s.created_at, i.product_id, i.code as product_code,
          i.name as product_name, i.unit_type, m.quantity_milli, m.before_milli, m.after_milli, null::text as reason,
          null::text as adjustment_type
        from pos_private.stock_movements m
        join pos_private.sale_items i using (sale_id, product_id)
        join pos_private.sales s on s.id = m.sale_id
        where p_product_id is null or m.product_id = p_product_id
        union all
        select 'purchase', p.id, p.created_at, i.product_id, i.product_code, i.product_name, i.unit_type,
          m.quantity_milli, m.before_milli, m.after_milli, p.document_identity, null::text
        from pos_private.purchase_stock_movements m
        join pos_private.purchase_items i using (purchase_id, product_id)
        join pos_private.purchases p on p.id = m.purchase_id
        where p_product_id is null or m.product_id = p_product_id
        union all
        select 'adjustment', a.id, a.created_at, a.product_id, a.product_code, a.product_name, a.unit_type,
          a.quantity_milli, a.before_milli, a.after_milli, a.reason, a.adjustment_type
        from pos_private.stock_adjustments a
        where p_product_id is null or a.product_id = p_product_id
      ) as all_movements
      order by created_at desc, source, source_id, product_id limit 50
    ) h
  ), '[]');
end;
$$;

create function public.pos_adjust_test_stock(p_request_id uuid, p_product_id uuid, p_quantity_milli bigint, p_reason text, p_type text)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.adjust_test_stock(p_request_id, p_product_id, p_quantity_milli, p_reason, p_type); $$;

create function public.pos_test_stock_history(p_product_id uuid default null)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.test_stock_history(p_product_id); $$;

revoke all on function pos_private.adjust_test_stock(uuid, uuid, bigint, text, text), pos_private.test_stock_history(uuid),
  public.pos_adjust_test_stock(uuid, uuid, bigint, text, text), public.pos_test_stock_history(uuid)
  from public, anon, authenticated;
grant execute on function pos_private.adjust_test_stock(uuid, uuid, bigint, text, text), pos_private.test_stock_history(uuid),
  public.pos_adjust_test_stock(uuid, uuid, bigint, text, text), public.pos_test_stock_history(uuid) to authenticated;
