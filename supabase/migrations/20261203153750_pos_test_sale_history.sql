alter table pos_private.sales
  add column sale_number bigint generated always as identity unique;

create index pos_sales_operator_history_idx on pos_private.sales (operator_id, created_at desc, sale_number desc);

create function pos_private.test_sale_history(p_query text)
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
        and exists (select from pos_private.sale_items i where i.sale_id = s.id and starts_with(i.code, 'TEST-'))
        and not exists (select from pos_private.sale_items i where i.sale_id = s.id and not starts_with(i.code, 'TEST-'))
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

create function public.pos_test_sale_history(p_query text)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select pos_private.test_sale_history(p_query);
$$;

revoke all on function pos_private.test_sale_history(text), public.pos_test_sale_history(text) from public, anon, authenticated;
grant execute on function pos_private.test_sale_history(text), public.pos_test_sale_history(text) to authenticated;

create or replace function pos_private.checkout_test_sale_for_owner(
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
    or p_owner_slot not between 1 and 3 then
    raise exception 'Revisá la referencia y el dueño de la venta.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || p_request_id::text, 0));
  select * into existing from pos_private.sales where operator_id = actor and request_id = p_request_id;
  if existing.id is not null and (existing.reference, existing.owner_slot) is distinct from (sale_reference, p_owner_slot) then
    raise exception 'La solicitud ya identifica otro cobro.' using errcode = '23505';
  end if;

  receipt := pos_private.checkout_test_sale(
    p_request_id, p_items, p_subtotal_cents, p_first_method, p_second_method, p_first_base_cents, p_cash_received_cents
  );
  if existing.id is null and (sale_reference is not null or p_owner_slot is not null) then
    update pos_private.sales set reference = sale_reference, owner_slot = p_owner_slot where id = (receipt->>'id')::uuid;
  end if;
  select sale_number into strict confirmed_number from pos_private.sales where id = (receipt->>'id')::uuid;
  return receipt || jsonb_build_object('reference', sale_reference, 'owner_slot', p_owner_slot, 'sale_number', confirmed_number::text);
end;
$$;

create or replace function pos_private.checkout_test_sale_with_reference(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint, p_reference text
)
returns jsonb
language sql security invoker set search_path = ''
as $$
  select pos_private.checkout_test_sale_for_owner(
    p_request_id, p_items, p_subtotal_cents, p_first_method, p_second_method, p_first_base_cents,
    p_cash_received_cents, p_reference, null::smallint
  ) - 'owner_slot' - 'sale_number';
$$;
