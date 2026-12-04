create table pos_backup_private.drive_folders (
  shop_id text not null check (length(shop_id) between 1 and 128),
  account_key text not null check (account_key ~ '^[A-Za-z0-9_-]{43}$'),
  folder_id text not null unique check (folder_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  primary key (shop_id, account_key)
);

create table pos_backup_private.drive_connections (
  shop_id text primary key,
  account_key text not null,
  encrypted_token text not null check (
    length(encrypted_token) between 43 and 12000 and encrypted_token ~ '^v1[.][A-Za-z0-9_-]+$'
  ),
  foreign key (shop_id, account_key) references pos_backup_private.drive_folders (shop_id, account_key)
);

alter table pos_backup_private.drive_folders enable row level security;
alter table pos_backup_private.drive_connections enable row level security;
revoke all on pos_backup_private.drive_folders, pos_backup_private.drive_connections from public, anon, authenticated, service_role;
grant select, insert, update (folder_id) on pos_backup_private.drive_folders to service_role;
grant select (shop_id, account_key), insert, update on pos_backup_private.drive_connections to service_role;
grant select (encrypted_token), delete on pos_backup_private.drive_pending_credentials to service_role;

create function pos_backup_private.require_drive_manager(p_actor_id uuid)
returns void language plpgsql stable security invoker set search_path = ''
as $$
begin
  if not exists (select 1 from pos_private.staff where user_id = p_actor_id and can_manage) then
    raise exception 'Acceso de gestión requerido.' using errcode = '42501';
  end if;
end;
$$;

create function public.pos_drive_connection_state(p_shop_id text, p_actor_id uuid)
returns text language plpgsql stable security invoker set search_path = ''
as $$
begin
  perform pos_backup_private.require_drive_manager(p_actor_id);
  return case
    when exists (select 1 from pos_backup_private.drive_pending_credentials where shop_id = p_shop_id) then 'pending_folder'
    when exists (select 1 from pos_backup_private.drive_connections where shop_id = p_shop_id) then 'ready'
    else 'disconnected'
  end;
end;
$$;

create function public.pos_drive_load_pending(p_shop_id text, p_actor_id uuid)
returns text language plpgsql stable security invoker set search_path = ''
as $$
begin
  perform pos_backup_private.require_drive_manager(p_actor_id);
  return (select encrypted_token from pos_backup_private.drive_pending_credentials where shop_id = p_shop_id);
end;
$$;

create function public.pos_drive_reserve_folder(p_shop_id text, p_actor_id uuid, p_account_key text, p_candidate text)
returns text language plpgsql security invoker set search_path = ''
as $$
declare
  v_folder_id text;
begin
  perform pos_backup_private.require_drive_manager(p_actor_id);
  if p_candidate is null then
    return (select folder_id from pos_backup_private.drive_folders where shop_id = p_shop_id and account_key = p_account_key);
  end if;
  insert into pos_backup_private.drive_folders as folders (shop_id, account_key, folder_id)
  values (p_shop_id, p_account_key, p_candidate)
  on conflict (shop_id, account_key) do update set folder_id = folders.folder_id
  returning folder_id into v_folder_id;
  return v_folder_id;
end;
$$;

create function public.pos_drive_activate_folder(
  p_shop_id text, p_actor_id uuid, p_account_key text, p_folder_id text, p_encrypted_token text
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
  perform pos_backup_private.require_drive_manager(p_actor_id);
  if not exists (select 1 from pos_backup_private.drive_folders
    where shop_id = p_shop_id and account_key = p_account_key and folder_id = p_folder_id) then
    return false;
  end if;
  delete from pos_backup_private.drive_pending_credentials
    where shop_id = p_shop_id and encrypted_token = p_encrypted_token;
  if not found then
    return not exists (select 1 from pos_backup_private.drive_pending_credentials where shop_id = p_shop_id)
      and exists (select 1 from pos_backup_private.drive_connections where shop_id = p_shop_id and account_key = p_account_key);
  end if;
  insert into pos_backup_private.drive_connections (shop_id, account_key, encrypted_token)
  values (p_shop_id, p_account_key, p_encrypted_token)
  on conflict (shop_id) do update set account_key = p_account_key, encrypted_token = p_encrypted_token;
  return true;
end;
$$;

revoke all on function pos_backup_private.require_drive_manager(uuid), public.pos_drive_connection_state(text, uuid),
  public.pos_drive_load_pending(text, uuid), public.pos_drive_reserve_folder(text, uuid, text, text),
  public.pos_drive_activate_folder(text, uuid, text, text, text) from public, anon, authenticated, service_role;
grant execute on function pos_backup_private.require_drive_manager(uuid), public.pos_drive_connection_state(text, uuid),
  public.pos_drive_load_pending(text, uuid), public.pos_drive_reserve_folder(text, uuid, text, text),
  public.pos_drive_activate_folder(text, uuid, text, text, text) to service_role;
