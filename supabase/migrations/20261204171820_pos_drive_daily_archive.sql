create table pos_backup_private.drive_daily_archives (
  shop_id text not null,
  account_key text not null,
  backup_date date not null,
  file_id text not null unique check (file_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  primary key (shop_id, account_key, backup_date),
  foreign key (shop_id, account_key) references pos_backup_private.drive_folders (shop_id, account_key)
);

alter table pos_backup_private.drive_daily_archives enable row level security;
revoke all on pos_backup_private.drive_daily_archives from public, anon, authenticated, service_role;
grant select, insert, update (file_id) on pos_backup_private.drive_daily_archives to service_role;
grant select (encrypted_token) on pos_backup_private.drive_connections to service_role;

create function public.pos_drive_load_backup_connection(p_shop_id text)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'shopId', connection.shop_id,
    'accountKey', connection.account_key,
    'folderId', folder.folder_id,
    'encryptedToken', connection.encrypted_token
  )
  from pos_backup_private.drive_connections as connection
  join pos_backup_private.drive_folders as folder using (shop_id, account_key)
  where connection.shop_id = p_shop_id;
$$;

create function public.pos_drive_reserve_archive(
  p_shop_id text, p_account_key text, p_folder_id text, p_backup_date date, p_candidate text
)
returns text language plpgsql security invoker set search_path = ''
as $$
declare
  v_file_id text;
begin
  perform 1 from pos_backup_private.drive_connections as connection
  join pos_backup_private.drive_folders as folder using (shop_id, account_key)
  where connection.shop_id = p_shop_id and connection.account_key = p_account_key and folder.folder_id = p_folder_id
  for share of connection;
  if not found then
    raise exception 'La conexión de respaldo cambió.' using errcode = '42501';
  end if;

  if p_candidate is null then
    return (select file_id from pos_backup_private.drive_daily_archives
      where shop_id = p_shop_id and account_key = p_account_key and backup_date = p_backup_date);
  end if;

  insert into pos_backup_private.drive_daily_archives as archive (shop_id, account_key, backup_date, file_id)
    values (p_shop_id, p_account_key, p_backup_date, p_candidate)
  on conflict (shop_id, account_key, backup_date) do update set file_id = archive.file_id
  returning file_id into v_file_id;
  return v_file_id;
end;
$$;

revoke all on function public.pos_drive_load_backup_connection(text),
  public.pos_drive_reserve_archive(text, text, text, date, text) from public, anon, authenticated, service_role;
grant execute on function public.pos_drive_load_backup_connection(text),
  public.pos_drive_reserve_archive(text, text, text, date, text) to service_role;
