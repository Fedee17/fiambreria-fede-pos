create table pos_private.purchase_drafts (
  operator_id uuid not null,
  id uuid not null,
  revision uuid not null default gen_random_uuid(),
  form jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (operator_id, id)
);

alter table pos_private.purchases add column draft_id uuid, add column draft_revision uuid;
create unique index pos_purchases_confirmed_draft_idx on pos_private.purchases(operator_id, draft_id)
  where draft_id is not null;

alter table pos_private.purchase_drafts enable row level security;
revoke all on pos_private.purchase_drafts from public, anon, authenticated;

create function pos_private.test_purchase_drafts()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  perform pos_private.require_manager();
  return coalesce((
    select jsonb_agg(to_jsonb(d) - 'operator_id' order by d.updated_at desc, d.id)
    from pos_private.purchase_drafts d where d.operator_id = auth.uid()
  ), '[]');
end;
$$;

create function pos_private.save_test_purchase_draft(p_id uuid, p_revision uuid, p_form jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  draft pos_private.purchase_drafts%rowtype;
begin
  perform pos_private.require_manager();
  if p_id is null or p_form is null or octet_length(p_form::text) > 200000
    or jsonb_typeof(p_form->'document') is distinct from 'object'
    or jsonb_typeof(p_form->'lines') is distinct from 'array' then
    raise exception 'Revisá los datos del borrador.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_form->'lines') > 500 then
    raise exception 'El borrador supera las 500 líneas.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('draft:' || actor::text || ':' || p_id::text, 0));
  if exists (select 1 from pos_private.purchases where operator_id = actor and draft_id = p_id) then
    raise exception 'Este borrador ya se confirmó.' using errcode = 'P1301';
  end if;
  select * into draft from pos_private.purchase_drafts where operator_id = actor and id = p_id;
  if found and draft.form = p_form then
    return to_jsonb(draft) - 'operator_id';
  end if;
  if draft.revision is distinct from p_revision then
    raise exception 'El borrador cambió. Volvé a abrirlo.' using errcode = 'P1301';
  end if;
  insert into pos_private.purchase_drafts (operator_id, id, form) values (actor, p_id, p_form)
  on conflict (operator_id, id) do update set form = excluded.form, revision = gen_random_uuid(), updated_at = now()
  returning * into draft;
  return to_jsonb(draft) - 'operator_id';
end;
$$;

create function pos_private.confirm_test_purchase_draft(
  p_draft_id uuid, p_draft_revision uuid, p_request_id uuid, p_supplier_id uuid, p_document jsonb,
  p_items jsonb, p_total_cents bigint, p_declared_cents bigint, p_note text
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  revision_seen uuid;
  previous pos_private.purchases%rowtype;
  receipt jsonb;
begin
  perform pos_private.require_manager();
  if p_draft_id is null or p_draft_revision is null or p_request_id is null then
    raise exception 'Volvé a abrir el borrador.' using errcode = 'P1301';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('draft:' || actor::text || ':' || p_draft_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('purchase:' || actor::text || ':' || p_request_id::text, 0));
  select * into previous from pos_private.purchases where operator_id = actor and request_id = p_request_id;
  if found then
    if (previous.draft_id, previous.draft_revision) is distinct from (p_draft_id, p_draft_revision) then
      raise exception 'La solicitud corresponde a otra compra.' using errcode = 'P1301';
    end if;
    return pos_private.confirm_test_purchase(
      p_request_id, p_supplier_id, p_document, p_items, p_total_cents, p_declared_cents, p_note
    );
  end if;
  select revision into revision_seen from pos_private.purchase_drafts where operator_id = actor and id = p_draft_id;
  if revision_seen is distinct from p_draft_revision then
    raise exception 'El borrador cambió. Volvé a abrirlo.' using errcode = 'P1301';
  end if;
  receipt := pos_private.confirm_test_purchase(
    p_request_id, p_supplier_id, p_document, p_items, p_total_cents, p_declared_cents, p_note
  );
  update pos_private.purchases set draft_id = p_draft_id, draft_revision = p_draft_revision
  where operator_id = actor and request_id = p_request_id;
  delete from pos_private.purchase_drafts
  where operator_id = actor and id = p_draft_id and revision = p_draft_revision;
  return receipt;
end;
$$;

create function public.pos_test_purchase_drafts()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.test_purchase_drafts(); $$;

create function public.pos_save_test_purchase_draft(p_id uuid, p_revision uuid, p_form jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.save_test_purchase_draft(p_id, p_revision, p_form); $$;

create function public.pos_confirm_test_purchase_draft(
  p_draft_id uuid, p_draft_revision uuid, p_request_id uuid, p_supplier_id uuid, p_document jsonb,
  p_items jsonb, p_total_cents bigint, p_declared_cents bigint, p_note text
)
returns jsonb language sql security invoker set search_path = ''
as $$
  select pos_private.confirm_test_purchase_draft(
    p_draft_id, p_draft_revision, p_request_id, p_supplier_id, p_document, p_items, p_total_cents, p_declared_cents, p_note
  );
$$;

revoke all on function pos_private.test_purchase_drafts(), public.pos_test_purchase_drafts(),
  pos_private.save_test_purchase_draft(uuid, uuid, jsonb), public.pos_save_test_purchase_draft(uuid, uuid, jsonb),
  pos_private.confirm_test_purchase_draft(uuid, uuid, uuid, uuid, jsonb, jsonb, bigint, bigint, text),
  public.pos_confirm_test_purchase_draft(uuid, uuid, uuid, uuid, jsonb, jsonb, bigint, bigint, text)
  from public, anon, authenticated;
grant execute on function pos_private.test_purchase_drafts(), public.pos_test_purchase_drafts(),
  pos_private.save_test_purchase_draft(uuid, uuid, jsonb), public.pos_save_test_purchase_draft(uuid, uuid, jsonb),
  pos_private.confirm_test_purchase_draft(uuid, uuid, uuid, uuid, jsonb, jsonb, bigint, bigint, text),
  public.pos_confirm_test_purchase_draft(uuid, uuid, uuid, uuid, jsonb, jsonb, bigint, bigint, text)
  to authenticated;
