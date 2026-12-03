alter table pos_private.sales add column owner_slot smallint check (owner_slot between 1 and 3);

create function pos_private.checkout_test_sale_for_owner(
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
  return receipt || jsonb_build_object('reference', sale_reference, 'owner_slot', p_owner_slot);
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
  ) - 'owner_slot';
$$;

create function public.pos_checkout_test_sale_for_owner(
  p_request_id uuid, p_items jsonb, p_subtotal_cents bigint, p_first_method text,
  p_second_method text, p_first_base_cents bigint, p_cash_received_cents bigint,
  p_reference text, p_owner_slot smallint
)
returns jsonb
language sql security invoker set search_path = ''
as $$
  select pos_private.checkout_test_sale_for_owner(
    p_request_id, p_items, p_subtotal_cents, p_first_method, p_second_method, p_first_base_cents,
    p_cash_received_cents, p_reference, coalesce(p_owner_slot, 0::smallint)
  );
$$;

revoke all on function
  pos_private.checkout_test_sale_for_owner(uuid, jsonb, bigint, text, text, bigint, bigint, text, smallint),
  public.pos_checkout_test_sale_for_owner(uuid, jsonb, bigint, text, text, bigint, bigint, text, smallint)
  from public, anon, authenticated;
grant execute on function
  pos_private.checkout_test_sale_for_owner(uuid, jsonb, bigint, text, text, bigint, bigint, text, smallint),
  public.pos_checkout_test_sale_for_owner(uuid, jsonb, bigint, text, text, bigint, bigint, text, smallint)
  to authenticated;
