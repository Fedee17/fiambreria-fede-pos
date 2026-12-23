alter table pos_private.staff add column can_manage boolean not null default false;

alter table public.pos_products
  add column category text not null default 'Sin clasificar' check (length(category) between 1 and 100),
  add column stock_min_milli bigint check (stock_min_milli between 0 and 9007199254740991),
  add column last_purchase_cost_micros bigint check (last_purchase_cost_micros between 0 and 9007199254740991),
  add column gain_basis_points bigint check (gain_basis_points between 0 and 9007199254740991),
  add column revision bigint not null default 0,
  add column price_auto_updated_at timestamptz;

create table pos_private.suppliers (
  id uuid primary key,
  name text not null check (starts_with(name, 'TEST-') and length(name) between 6 and 150),
  legal_name text check (length(legal_name) <= 150),
  cuit text unique check (cuit = '20111111112'),
  phone text check (length(phone) <= 80),
  email text check (email ~* '^[^[:space:]@]+@[^[:space:]@]+\.test$' and length(email) <= 150),
  contact_name text check (length(contact_name) <= 150),
  address text check (length(address) <= 250),
  notes text check (length(notes) <= 500),
  active boolean not null default true,
  revision bigint not null default 0
);

alter table pos_private.suppliers enable row level security;
revoke all on pos_private.suppliers from public, anon, authenticated;

create function pos_private.can_manage()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from pos_private.staff where user_id = auth.uid() and can_manage);
$$;

create function pos_private.require_manager()
returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not pos_private.can_manage() then
    raise exception 'Acceso de gestión requerido.' using errcode = '42501';
  end if;
end;
$$;

create function pos_private.price_from_cost(p_micros bigint, p_gain bigint)
returns numeric
language sql immutable strict set search_path = ''
as $$
  select div(p_micros::numeric * (10000::numeric + p_gain) + 50000000, 100000000);
$$;

create function pos_private.test_catalog()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform pos_private.require_manager();
  return jsonb_build_object(
    'products', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.name, p.id) from public.pos_products p where starts_with(p.code, 'TEST-')
    ), '[]'),
    'suppliers', coalesce((
      select jsonb_agg(to_jsonb(s) order by s.name, s.id) from pos_private.suppliers s
    ), '[]')
  );
end;
$$;

create function pos_private.save_test_product(p_id uuid, p_revision bigint, p_form jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  current_product public.pos_products%rowtype;
  saved public.pos_products%rowtype;
  form record;
  resulting_stock bigint;
  price numeric;
  last_cost bigint;
  max_safe constant bigint := 9007199254740991;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'El producto no es válido.' using errcode = '22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    code text, barcode text, name text, category text, unit_type text, price_cents bigint,
    average_cost_micros bigint, gain_basis_points bigint, stock_min_milli bigint, controls_stock boolean, active boolean
  );
  if form.code is null or not starts_with(btrim(form.code), 'TEST-') or length(btrim(form.code)) not between 6 and 80
    or form.name is null or length(btrim(form.name)) not between 1 and 150
    or length(btrim(form.barcode)) > 80 or length(btrim(form.category)) > 100
    or form.unit_type is null or form.unit_type not in ('unit', 'kg')
    or form.price_cents not between 0 and max_safe
    or form.average_cost_micros not between 0 and max_safe
    or form.gain_basis_points not between 0 and max_safe
    or form.stock_min_milli not between 0 and max_safe
    or form.controls_stock is null or form.active is null then
    raise exception 'Revisá el código TEST-, nombre e importes del producto.' using errcode = '22023';
  end if;

  select * into current_product from public.pos_products where id = p_id and starts_with(code, 'TEST-') for update;
  if p_revision is distinct from current_product.revision then
    raise exception 'El producto cambió. Volvé a abrir la ficha.' using errcode = 'P1003';
  end if;
  if not form.controls_stock and coalesce(current_product.stock_milli, 0) <> 0 then
    raise exception 'Ajustá el stock a cero antes de desactivar su control.' using errcode = 'P1004';
  end if;
  if form.controls_stock then
    resulting_stock := coalesce(current_product.stock_milli, 0);
    if form.unit_type = 'unit' and (resulting_stock % 1000 <> 0 or form.stock_min_milli % 1000 <> 0) then
      raise exception 'Los productos por unidad aceptan existencias enteras.' using errcode = 'P1004';
    end if;
  end if;

  last_cost := coalesce(current_product.last_purchase_cost_micros, form.average_cost_micros);
  price := coalesce(pos_private.price_from_cost(last_cost, form.gain_basis_points), form.price_cents);
  if price is null or price not between 0 and max_safe then
    raise exception 'Completá un precio de venta válido o el costo y la ganancia.' using errcode = '22023';
  end if;
  if p_revision is null then
    insert into public.pos_products
      (id, code, barcode, name, category, unit_type, price_cents, average_cost_micros,
       last_purchase_cost_micros, gain_basis_points, stock_milli, stock_min_milli, active)
    values
      (p_id, btrim(form.code), nullif(btrim(form.barcode), ''), btrim(form.name),
       coalesce(nullif(btrim(form.category), ''), 'Sin clasificar'), form.unit_type, price,
       coalesce(form.average_cost_micros, 0), last_cost, form.gain_basis_points,
       resulting_stock, case when form.controls_stock then form.stock_min_milli end, form.active)
    returning * into saved;
  else
    update public.pos_products set
      code = btrim(form.code), barcode = nullif(btrim(form.barcode), ''), name = btrim(form.name),
      category = coalesce(nullif(btrim(form.category), ''), 'Sin clasificar'), unit_type = form.unit_type,
      price_cents = price, average_cost_micros = coalesce(form.average_cost_micros, 0),
      last_purchase_cost_micros = last_cost, gain_basis_points = form.gain_basis_points,
      stock_milli = resulting_stock, stock_min_milli = case when form.controls_stock then form.stock_min_milli end,
      active = form.active, revision = revision + 1
    where id = p_id returning * into saved;
  end if;
  return to_jsonb(saved);
exception
  when unique_violation then raise exception 'Ya existe un producto con ese código o código de barras.' using errcode = '23505';
end;
$$;

create function pos_private.save_test_supplier(p_id uuid, p_revision bigint, p_form jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  current_revision bigint;
  saved pos_private.suppliers%rowtype;
  form record;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'El proveedor no es válido.' using errcode = '22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    name text, legal_name text, cuit text, phone text, email text, contact_name text,
    address text, notes text, active boolean
  );
  select revision into current_revision from pos_private.suppliers where id = p_id for update;
  if p_revision is distinct from current_revision then
    raise exception 'El proveedor cambió. Volvé a abrir la ficha.' using errcode = 'P1003';
  end if;
  insert into pos_private.suppliers as current
    (id, name, legal_name, cuit, phone, email, contact_name, address, notes, active)
  values
    (p_id, btrim(form.name), nullif(btrim(form.legal_name), ''),
     nullif(regexp_replace(form.cuit, '[^0-9]', '', 'g'), ''), nullif(btrim(form.phone), ''),
     nullif(btrim(form.email), ''), nullif(btrim(form.contact_name), ''),
     nullif(btrim(form.address), ''), nullif(btrim(form.notes), ''), form.active)
  on conflict (id) do update set
    name = excluded.name, legal_name = excluded.legal_name, cuit = excluded.cuit, phone = excluded.phone,
    email = excluded.email, contact_name = excluded.contact_name, address = excluded.address, notes = excluded.notes,
    active = excluded.active, revision = current.revision + 1
  where current.revision = p_revision
  returning * into saved;
  if not found then
    raise exception 'El proveedor cambió. Volvé a abrir la ficha.' using errcode = 'P1003';
  end if;
  return to_jsonb(saved);
exception
  when unique_violation then raise exception 'Ya existe un proveedor con ese CUIT.' using errcode = '23505';
  when check_violation or not_null_violation then
    raise exception 'Revisá el nombre TEST-, el CUIT sintético y el correo .test del proveedor.' using errcode = '22023';
end;
$$;

create function public.pos_can_manage()
returns boolean language sql stable security invoker set search_path = ''
as $$ select pos_private.can_manage(); $$;

create function public.pos_test_catalog()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.test_catalog(); $$;

create function public.pos_save_test_product(p_id uuid, p_revision bigint, p_form jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.save_test_product(p_id, p_revision, p_form); $$;

create function public.pos_save_test_supplier(p_id uuid, p_revision bigint, p_form jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.save_test_supplier(p_id, p_revision, p_form); $$;

revoke all on function pos_private.can_manage(), pos_private.require_manager(), pos_private.price_from_cost(bigint, bigint),
  pos_private.test_catalog(), pos_private.save_test_product(uuid, bigint, jsonb),
  pos_private.save_test_supplier(uuid, bigint, jsonb), public.pos_can_manage(), public.pos_test_catalog(),
  public.pos_save_test_product(uuid, bigint, jsonb), public.pos_save_test_supplier(uuid, bigint, jsonb)
  from public, anon, authenticated;

grant execute on function pos_private.can_manage(), pos_private.test_catalog(),
  pos_private.save_test_product(uuid, bigint, jsonb), pos_private.save_test_supplier(uuid, bigint, jsonb),
  public.pos_can_manage(), public.pos_test_catalog(), public.pos_save_test_product(uuid, bigint, jsonb),
  public.pos_save_test_supplier(uuid, bigint, jsonb) to authenticated;
