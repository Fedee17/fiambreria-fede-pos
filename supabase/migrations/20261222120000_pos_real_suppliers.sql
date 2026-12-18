-- Proveedores with real data. A supplier is identified by its supplier key (the same rule that
-- Recepción uses), so the sheet joins the receipts and products that already name it.
-- The sheet keeps contact and tax details; receipts and products keep using the supplier name.

create table pos_private.real_suppliers (
  supplier_key text primary key check (supplier_key <> ''),
  name text not null check (length(name) between 1 and 150),
  legal_name text check (length(legal_name) between 1 and 150),
  cuit text check (cuit ~ '^[0-9]{11}$'),
  phone text check (length(phone) between 1 and 80),
  email text check (length(email) <= 150 and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  contact_name text check (length(contact_name) between 1 and 150),
  address text check (length(address) between 1 and 250),
  notes text check (length(notes) between 1 and 500),
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  check (supplier_key = pos_private.receipt_supplier_key(name))
);

create unique index real_suppliers_cuit_key on pos_private.real_suppliers (cuit) where cuit is not null;

alter table pos_private.real_suppliers enable row level security;
revoke all on pos_private.real_suppliers from public, anon, authenticated;

-- CUIT: eleven digits with a valid check digit.
create function pos_private.valid_cuit(p_cuit text)
returns boolean
language sql immutable strict set search_path = ''
as $function$
  select case when p_cuit !~ '^[0-9]{11}$' then false else (
    select case 11 - sum(substr(p_cuit, position::integer, 1)::integer * weight) % 11
      when 11 then 0 when 10 then -1 else 11 - sum(substr(p_cuit, position::integer, 1)::integer * weight) % 11 end
      = substr(p_cuit, 11, 1)::integer
    from unnest(array[5, 4, 3, 2, 7, 6, 5, 4, 3, 2]) with ordinality as weights(weight, position)
  ) end;
$function$;

-- Spelling already in use for a supplier: the most recent receipt, then a supplier sheet,
-- then another product's usual supplier.
create or replace function pos_private.known_supplier_name(p_name text)
returns text
language sql stable security definer
set search_path = ''
as $function$
  select coalesce(
    (select r.supplier from pos_private.real_receipts r
      where pos_private.receipt_supplier_key(r.supplier) = pos_private.receipt_supplier_key(p_name)
      order by r.received_on desc, r.created_at desc limit 1),
    (select s.name from pos_private.real_suppliers s
      where s.supplier_key = pos_private.receipt_supplier_key(p_name)),
    (select p.usual_supplier from public.pos_products p
      where not p.is_test and p.usual_supplier is not null
        and pos_private.receipt_supplier_key(p.usual_supplier) = pos_private.receipt_supplier_key(p_name)
      order by p.usual_supplier limit 1));
$function$;

-- Known supplier names, one spelling per supplier key: receipts first, then sheets, then products.
create function pos_private.known_supplier_names()
returns table(supplier_key text, name text)
language sql stable security definer
set search_path = ''
as $function$
  select distinct on (pos_private.receipt_supplier_key(names.name))
    pos_private.receipt_supplier_key(names.name), names.name
  from (
    select r.supplier as name, 0 as source, r.received_on as seen, r.created_at from pos_private.real_receipts r
    union all
    select s.name, 1, null, null from pos_private.real_suppliers s
    union all
    select p.usual_supplier, 2, null, null from public.pos_products p where not p.is_test and p.usual_supplier is not null
  ) names
  where pos_private.receipt_supplier_key(names.name) <> ''
  order by pos_private.receipt_supplier_key(names.name), names.source, names.seen desc nulls last,
    names.created_at desc nulls last, names.name;
$function$;

revoke all on function pos_private.valid_cuit(text), pos_private.known_supplier_names()
  from public, anon, authenticated;

CREATE OR REPLACE FUNCTION pos_private.real_products(p_query text, p_offset integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  search_text text := translate(lower(btrim(coalesce(p_query, ''))), 'áéíóúüñ', 'aeiouun');
begin
  perform pos_private.require_manager();
  if length(search_text) > 150 or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'La búsqueda no es válida.' using errcode = '22023';
  end if;

  return (
    with page as (
      select id, code, name, barcode, category, unit_type, scale_plu, price_cents, active,
        average_cost_micros, last_purchase_cost_micros, gain_basis_points, stock_milli, stock_min_milli, revision,
        usual_supplier
      from public.pos_products
      where not is_test and (search_text = '' or strpos(translate(lower(name), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(translate(lower(code), 'áéíóúüñ', 'aeiouun'), search_text) > 0 or strpos(translate(lower(barcode), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(translate(lower(usual_supplier), 'áéíóúüñ', 'aeiouun'), search_text) > 0)
      order by name, id offset p_offset limit 51
    )
    select jsonb_build_object(
      'products', coalesce((select jsonb_agg(to_jsonb(first_page) order by name, id)
        from (select * from page order by name, id limit 50) first_page), '[]'::jsonb),
      'has_more', (select count(*) = 51 from page),
      'categories', coalesce((select jsonb_agg(distinct category) from public.pos_products where not is_test), '[]'::jsonb),
      -- Known suppliers, one spelling per supplier key, to choose from in the sheet.
      'suppliers', coalesce((select jsonb_agg(known.name order by known.name)
        from pos_private.known_supplier_names() known), '[]'::jsonb)
    )
  );
end;
$function$;

-- Proveedores list: every known supplier, with its sheet (if any) and what it delivered.
create function pos_private.real_supplier_list(p_query text)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $function$
declare
  search_text text := translate(lower(btrim(coalesce(p_query, ''))), 'áéíóúüñ', 'aeiouun');
begin
  perform pos_private.require_manager();
  if length(search_text) > 150 then
    raise exception 'La búsqueda no es válida.' using errcode = '22023';
  end if;

  return coalesce((
    select jsonb_agg(row_data order by row_data->>'name')
    from (
      select jsonb_build_object(
        'name', known.name, 'legal_name', s.legal_name, 'cuit', s.cuit, 'phone', s.phone, 'email', s.email,
        'contact_name', s.contact_name, 'address', s.address, 'notes', s.notes, 'revision', s.revision,
        'receipt_count', (select count(*) from pos_private.real_receipts r
          where pos_private.receipt_supplier_key(r.supplier) = known.supplier_key),
        'last_received_on', (select max(r.received_on) from pos_private.real_receipts r
          where pos_private.receipt_supplier_key(r.supplier) = known.supplier_key),
        'product_count', (select count(*) from public.pos_products p
          where not p.is_test and pos_private.receipt_supplier_key(p.usual_supplier) = known.supplier_key)
      ) as row_data
      from pos_private.known_supplier_names() known
      left join pos_private.real_suppliers s on s.supplier_key = known.supplier_key
      where search_text = ''
        or strpos(translate(lower(known.name), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(translate(lower(s.legal_name), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(translate(lower(s.contact_name), 'áéíóúüñ', 'aeiouun'), search_text) > 0
        or strpos(s.cuit, regexp_replace(search_text, '[^0-9]', '', 'g')) > 0 and search_text ~ '[0-9]'
      limit 1000
    ) rows
  ), '[]'::jsonb);
end;
$function$;

-- Creates or updates a supplier sheet. The name identifies the supplier and is fixed once in use;
-- p_revision is null for a supplier that has no sheet yet.
create function pos_private.save_real_supplier(p_revision bigint, p_form jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $function$
declare
  form record;
  key text;
  saved pos_private.real_suppliers%rowtype;
  conflicting_constraint text;
begin
  perform pos_private.require_manager();
  if jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'La ficha del proveedor no es válida.' using errcode = '22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    name text, legal_name text, cuit text, phone text, email text, contact_name text, address text, notes text
  );
  form.name := nullif(btrim(regexp_replace(form.name, '[[:space:]]+', ' ', 'g')), '');
  form.legal_name := nullif(btrim(form.legal_name), '');
  form.cuit := nullif(regexp_replace(coalesce(form.cuit, ''), '[^0-9]', '', 'g'), '');
  form.phone := nullif(btrim(form.phone), '');
  form.email := nullif(lower(btrim(form.email)), '');
  form.contact_name := nullif(btrim(form.contact_name), '');
  form.address := nullif(btrim(form.address), '');
  form.notes := nullif(btrim(form.notes), '');
  key := pos_private.receipt_supplier_key(form.name);
  if form.name is null or length(form.name) > 150 or coalesce(key, '') = ''
    or length(form.legal_name) > 150 or length(form.phone) > 80 or length(form.contact_name) > 150
    or length(form.address) > 250 or length(form.notes) > 500 then
    raise exception 'Revisá los datos del proveedor.' using errcode = '22023';
  end if;
  if form.cuit is not null and not pos_private.valid_cuit(form.cuit) then
    raise exception 'El CUIT no es válido.' using errcode = 'P1201';
  end if;
  if form.email is not null and (length(form.email) > 150 or form.email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
    raise exception 'El correo electrónico no es válido.' using errcode = 'P1202';
  end if;

  if p_revision is null then
    insert into pos_private.real_suppliers (supplier_key, name, legal_name, cuit, phone, email, contact_name, address, notes)
    values (key, coalesce(pos_private.known_supplier_name(form.name), form.name), form.legal_name, form.cuit,
      form.phone, form.email, form.contact_name, form.address, form.notes)
    on conflict (supplier_key) do nothing
    returning * into saved;
    if not found then
      -- A lost response is retried with the same sheet: return it. Anything else already has a sheet.
      select * into saved from pos_private.real_suppliers s where s.supplier_key = key
        and (s.legal_name, s.cuit, s.phone, s.email, s.contact_name, s.address, s.notes)
          is not distinct from (form.legal_name, form.cuit, form.phone, form.email, form.contact_name, form.address, form.notes);
      if not found then
        raise exception 'Ese proveedor ya tiene una ficha.' using errcode = 'P1203';
      end if;
    end if;
  else
    update pos_private.real_suppliers s
    set legal_name = form.legal_name, cuit = form.cuit, phone = form.phone, email = form.email,
      contact_name = form.contact_name, address = form.address, notes = form.notes,
      revision = s.revision + 1, updated_at = now()
    where s.supplier_key = key and s.revision = p_revision
    returning * into saved;
    if not found then
      raise exception 'El proveedor cambió o no está disponible.' using errcode = 'P1003';
    end if;
  end if;
  return to_jsonb(saved) - 'supplier_key' - 'updated_at';
exception when unique_violation then
  get stacked diagnostics conflicting_constraint = constraint_name;
  if conflicting_constraint = 'real_suppliers_cuit_key' then
    raise exception 'Otro proveedor ya usa ese CUIT.' using errcode = 'P1204';
  end if;
  raise;
end;
$function$;

create function public.pos_real_suppliers(p_query text)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.real_supplier_list(p_query); $$;

create function public.pos_save_real_supplier(p_revision bigint, p_form jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.save_real_supplier(p_revision, p_form); $$;

revoke all on function pos_private.real_supplier_list(text), public.pos_real_suppliers(text),
  pos_private.save_real_supplier(bigint, jsonb), public.pos_save_real_supplier(bigint, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function pos_private.real_supplier_list(text), public.pos_real_suppliers(text),
  pos_private.save_real_supplier(bigint, jsonb), public.pos_save_real_supplier(bigint, jsonb) to authenticated;
