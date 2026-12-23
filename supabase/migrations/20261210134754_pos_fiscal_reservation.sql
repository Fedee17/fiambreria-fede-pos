create table pos_private.fiscal_reservations (
  operator_id uuid not null references pos_private.staff (user_id),
  request_id uuid not null,
  issuer_cuit text not null check (issuer_cuit ~ '^[0-9]{11}$'),
  point_of_sale integer not null check (point_of_sale > 0),
  document_type integer not null check (document_type in (1, 6)),
  document_number integer not null check (document_number between 1 and 99999999),
  document_date date not null check (isfinite(document_date)),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and snapshot <> '{}'::jsonb),
  primary key (operator_id, request_id),
  unique (issuer_cuit, point_of_sale, document_type)
);

alter table pos_private.fiscal_reservations enable row level security;
revoke all on pos_private.fiscal_reservations from public, anon, authenticated, service_role;
grant usage on schema pos_private to service_role;
grant select, insert on pos_private.fiscal_reservations to service_role;

-- The current RPC is only for the simulated server flow. The first successful
-- caller owns the send; after a restart the stored request is for consultation.
create function public.pos_reserve_fiscal_test_invoice(
  p_operator_id uuid, p_request_id uuid, p_issuer_cuit text, p_point_of_sale integer,
  p_document_type integer, p_document_number integer, p_document_date date, p_snapshot jsonb
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  v_reservation pos_private.fiscal_reservations%rowtype;
begin
  insert into pos_private.fiscal_reservations (
    operator_id, request_id, issuer_cuit, point_of_sale, document_type, document_number, document_date, snapshot
  ) values (
    p_operator_id, p_request_id, p_issuer_cuit, p_point_of_sale, p_document_type, p_document_number, p_document_date, p_snapshot
  ) on conflict do nothing
  returning * into v_reservation;

  if found then
    return to_jsonb(v_reservation) || jsonb_build_object('should_send', true);
  end if;

  select * into v_reservation from pos_private.fiscal_reservations
    where operator_id = p_operator_id and request_id = p_request_id;
  if not found then
    raise exception 'Hay un comprobante pendiente para este punto de venta y tipo.' using errcode = '55000';
  end if;
  if (v_reservation.issuer_cuit, v_reservation.point_of_sale, v_reservation.document_type, v_reservation.snapshot)
      is distinct from (p_issuer_cuit, p_point_of_sale, p_document_type, p_snapshot) then
    raise exception 'El ticket ya tiene un comprobante reservado con otros datos.' using errcode = '22023';
  end if;

  return to_jsonb(v_reservation) || jsonb_build_object('should_send', false);
end;
$$;

create function public.pos_load_fiscal_test_reservation(p_operator_id uuid, p_request_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  select to_jsonb(reservation) from pos_private.fiscal_reservations as reservation
  where operator_id = p_operator_id and request_id = p_request_id;
$$;

revoke all on function public.pos_reserve_fiscal_test_invoice(uuid, uuid, text, integer, integer, integer, date, jsonb),
  public.pos_load_fiscal_test_reservation(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.pos_reserve_fiscal_test_invoice(uuid, uuid, text, integer, integer, integer, date, jsonb),
  public.pos_load_fiscal_test_reservation(uuid, uuid) to service_role;
