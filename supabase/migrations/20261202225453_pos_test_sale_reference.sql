alter table pos_private.sales add column reference text
  check (char_length(reference) between 1 and 32 and reference !~ '[[:cntrl:]]');

create function pos_private.checkout_test_sale_with_reference(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint, p_reference text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  sale_reference text := nullif(btrim(p_reference), '');
  existing pos_private.sales%rowtype;
  receipt jsonb;
begin
  if actor is null or not pos_private.is_staff() then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  if char_length(sale_reference) > 32 or sale_reference ~ '[[:cntrl:]]' then
    raise exception 'La referencia de venta no es válida.' using errcode = '22023';
  end if;
  -- Use the same transaction lock as checkout, including legacy requests.
  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || p_request_id::text, 0));
  select * into existing from pos_private.sales where operator_id = actor and request_id = p_request_id;
  if existing.id is not null and existing.reference is distinct from sale_reference then
    raise exception 'La solicitud ya identifica otro cobro.' using errcode = '23505';
  end if;

  receipt := pos_private.checkout_test_sale(
    p_request_id, p_items, p_subtotal_cents, p_first_method, p_second_method, p_first_base_cents, p_cash_received_cents
  );
  if existing.id is null and sale_reference is not null then
    update pos_private.sales set reference = sale_reference where id = (receipt->>'id')::uuid;
  end if;
  return receipt || jsonb_build_object('reference', sale_reference);
end;
$$;

create function public.pos_checkout_test_sale_with_reference(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint, p_reference text
)
returns jsonb
language sql security invoker set search_path = ''
as $$
  select pos_private.checkout_test_sale_with_reference(
    p_request_id, p_items, p_subtotal_cents, p_first_method, p_second_method, p_first_base_cents,
    p_cash_received_cents, p_reference
  );
$$;

create or replace function public.pos_checkout_test_sale(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text default null, p_first_base_cents bigint default null, p_cash_received_cents bigint default null
)
returns jsonb
language sql security invoker set search_path = ''
as $$
  select pos_private.checkout_test_sale_with_reference(
    p_request_id, p_items, p_subtotal_cents, p_first_method, p_second_method, p_first_base_cents,
    p_cash_received_cents, null
  ) - 'reference';
$$;

revoke all on function
  pos_private.checkout_test_sale(uuid, jsonb, bigint, text, text, bigint, bigint),
  pos_private.checkout_test_sale_with_reference(uuid, jsonb, bigint, text, text, bigint, bigint, text),
  public.pos_checkout_test_sale_with_reference(uuid, jsonb, bigint, text, text, bigint, bigint, text)
  from public, anon, authenticated;
grant execute on function
  pos_private.checkout_test_sale_with_reference(uuid, jsonb, bigint, text, text, bigint, bigint, text),
  public.pos_checkout_test_sale_with_reference(uuid, jsonb, bigint, text, text, bigint, bigint, text)
  to authenticated;
