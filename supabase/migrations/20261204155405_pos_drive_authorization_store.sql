create schema pos_backup_private;
revoke all on schema pos_backup_private from public, anon, authenticated;
grant usage on schema pos_backup_private to service_role;

create table pos_backup_private.drive_attempts (
  shop_id text not null check (length(shop_id) between 1 and 128),
  actor_id uuid not null references auth.users(id) on delete cascade,
  state_digest text not null unique check (state_digest ~ '^[A-Za-z0-9_-]{43}$'),
  verifier text not null check (verifier ~ '^[A-Za-z0-9_-]{43}$'),
  expires_at timestamptz not null,
  primary key (shop_id, actor_id)
);
create index drive_attempts_expires_idx on pos_backup_private.drive_attempts (expires_at);

create table pos_backup_private.drive_pending_credentials (
  shop_id text primary key check (length(shop_id) between 1 and 128),
  encrypted_token text not null check (
    length(encrypted_token) between 43 and 12000 and encrypted_token ~ '^v1[.][A-Za-z0-9_-]+$'
  ),
  updated_at timestamptz not null default now()
);

alter table pos_backup_private.drive_attempts enable row level security;
alter table pos_backup_private.drive_pending_credentials enable row level security;
revoke all on all tables in schema pos_backup_private from public, anon, authenticated, service_role;
grant select, insert, update, delete on pos_backup_private.drive_attempts to service_role;
grant insert, update on pos_backup_private.drive_pending_credentials to service_role;
grant select (shop_id) on pos_backup_private.drive_pending_credentials to service_role;
grant usage on schema pos_private to service_role;
grant select (user_id, can_manage) on pos_private.staff to service_role;

create function public.pos_drive_start_attempt(
  p_shop_id text, p_actor_id uuid, p_state_digest text, p_verifier text
)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if not exists (select 1 from pos_private.staff where user_id = p_actor_id and can_manage) then
    raise exception 'Acceso de gestión requerido.' using errcode = '42501';
  end if;

  delete from pos_backup_private.drive_attempts where expires_at <= statement_timestamp();
  insert into pos_backup_private.drive_attempts (shop_id, actor_id, state_digest, verifier, expires_at)
  values (p_shop_id, p_actor_id, p_state_digest, p_verifier, statement_timestamp() + interval '10 minutes')
  on conflict (shop_id, actor_id) do update
    set state_digest = excluded.state_digest, verifier = excluded.verifier, expires_at = excluded.expires_at;
end;
$$;

create function public.pos_drive_consume_attempt(p_shop_id text, p_actor_id uuid, p_state_digest text)
returns text language sql security invoker set search_path = ''
as $$
  delete from pos_backup_private.drive_attempts
  where shop_id = p_shop_id and actor_id = p_actor_id and state_digest = p_state_digest
    and expires_at > statement_timestamp()
    and exists (select 1 from pos_private.staff where user_id = p_actor_id and can_manage)
  returning verifier;
$$;

create function public.pos_drive_save_pending(p_shop_id text, p_actor_id uuid, p_encrypted_token text)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if not exists (select 1 from pos_private.staff where user_id = p_actor_id and can_manage) then
    raise exception 'Acceso de gestión requerido.' using errcode = '42501';
  end if;

  insert into pos_backup_private.drive_pending_credentials (shop_id, encrypted_token)
  values (p_shop_id, p_encrypted_token)
  on conflict (shop_id) do update
    set encrypted_token = p_encrypted_token, updated_at = statement_timestamp();
end;
$$;

revoke all on function public.pos_drive_start_attempt(text, uuid, text, text),
  public.pos_drive_consume_attempt(text, uuid, text), public.pos_drive_save_pending(text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.pos_drive_start_attempt(text, uuid, text, text),
  public.pos_drive_consume_attempt(text, uuid, text), public.pos_drive_save_pending(text, uuid, text)
  to service_role;
