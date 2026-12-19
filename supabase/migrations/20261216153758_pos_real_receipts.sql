create table pos_private.real_receipts (
  id uuid primary key,
  operator_id uuid not null,
  supplier text not null,
  received_on date not null,
  declared_total_cents bigint check (declared_total_cents between 0 and 9007199254740991),
  request jsonb not null,
  created_at timestamptz not null default now()
);

create table pos_private.real_receipt_documents (
  receipt_id uuid not null references pos_private.real_receipts(id),
  supplier_key text not null,
  reference text not null,
  primary key (supplier_key, reference)
);

create table pos_private.real_receipt_items (
  receipt_id uuid not null references pos_private.real_receipts(id),
  product_id uuid not null references public.pos_products(id),
  product_code text not null,
  product_name text not null,
  unit_type text not null,
  quantity_milli bigint not null check (quantity_milli > 0),
  before_milli bigint,
  after_milli bigint not null check (after_milli = coalesce(before_milli, 0) + quantity_milli),
  primary key (receipt_id, product_id)
);

create function pos_private.real_receipt_result(p_id uuid)
returns jsonb
language sql stable set search_path = ''
as $function$
  select jsonb_build_object(
    'id', r.id, 'supplier', r.supplier, 'received_on', r.received_on,
    'declared_total_cents', r.declared_total_cents, 'created_at', r.created_at,
    'documents', (select jsonb_agg(d.reference order by d.reference) from pos_private.real_receipt_documents d where d.receipt_id = r.id),
    'items', (select jsonb_agg(to_jsonb(i) - 'receipt_id' order by i.product_name, i.product_id) from pos_private.real_receipt_items i where i.receipt_id = r.id)
  )
  from pos_private.real_receipts r where r.id = p_id
$function$;

create function pos_private.confirm_real_receipt(p_id uuid, p_form jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  form record;
  receipt pos_private.real_receipts%rowtype;
  item record;
  product public.pos_products%rowtype;
  supplier_name text;
  next_stock bigint;
  max_safe constant bigint := 9007199254740991;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'Recepción incompleta.' using errcode='22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    supplier text, received_on date, declared_total_cents bigint,
    documents text[], items jsonb, initialize_stock boolean
  );
  supplier_name := btrim(form.supplier);
  if supplier_name is null or length(supplier_name) not between 1 and 150
     or form.received_on is null or form.received_on not between '2000-01-01'::date and current_date
     or form.declared_total_cents not between 0 and max_safe
     or coalesce(cardinality(form.documents),0) not between 1 and 15
     or exists (select 1 from unnest(form.documents) d where d is null or btrim(d) !~ '^[0-9]{4,5}-[0-9]{8}$')
     or jsonb_typeof(form.items) is distinct from 'array' then
    raise exception 'Revisá el proveedor, la fecha y los comprobantes.' using errcode='22023';
  end if;
  if jsonb_array_length(form.items) not between 1 and 150 then
    raise exception 'Ingresá entre 1 y 150 productos.' using errcode='22023';
  end if;

  insert into pos_private.real_receipts(id,operator_id,supplier,received_on,declared_total_cents,request)
  values(p_id,auth.uid(),supplier_name,form.received_on,form.declared_total_cents,p_form)
  on conflict(id) do nothing;
  if not found then
    select * into receipt from pos_private.real_receipts where id=p_id;
    if receipt.operator_id is distinct from auth.uid() or receipt.request is distinct from p_form then
      raise exception 'La recepción ya se registró con otros datos.' using errcode='P1401';
    end if;
    return pos_private.real_receipt_result(p_id);
  end if;

  insert into pos_private.real_receipt_documents(receipt_id,supplier_key,reference)
  select p_id, upper(regexp_replace(supplier_name, '[[:space:]]+', ' ', 'g')),
    lpad(ltrim(split_part(btrim(d),'-',1),'0'),
      greatest(4,length(ltrim(split_part(btrim(d),'-',1),'0'))),'0') || '-' || split_part(btrim(d),'-',2)
  from unnest(form.documents) d order by 3;

  for item in
    select * from jsonb_to_recordset(form.items) as i(product_id uuid, quantity_milli bigint) order by product_id
  loop
    select * into product from public.pos_products where id=item.product_id and not is_test for update;
    if not found or product.unit_type not in ('unit','kg') then
      raise exception 'Un producto ya no está disponible para recibir mercadería.' using errcode='P1102';
    end if;
    if item.quantity_milli is null or item.quantity_milli not between 1 and max_safe
       or (product.unit_type='unit' and item.quantity_milli % 1000 <> 0) then
      raise exception 'Una cantidad no corresponde a la unidad de venta.' using errcode='22023';
    end if;
    if product.stock_milli is null and form.initialize_stock is distinct from true then
      raise exception 'Confirmá el conteo inicial para los artículos sin existencias configuradas.' using errcode='P1402';
    end if;
    next_stock := coalesce(product.stock_milli,0) + item.quantity_milli;
    if next_stock not between -max_safe and max_safe then
      raise exception 'La existencia está fuera de rango.' using errcode='22023';
    end if;
    insert into pos_private.real_receipt_items values (
      p_id, product.id, product.code, product.name, product.unit_type, item.quantity_milli, product.stock_milli, next_stock
    );
    update public.pos_products set stock_milli=next_stock, revision=revision+1 where id=product.id;
  end loop;
  return pos_private.real_receipt_result(p_id);
end;
$function$;

create function pos_private.real_receipts_recent()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
begin
  perform pos_private.require_manager();
  return coalesce((
    select jsonb_agg(pos_private.real_receipt_result(r.id) order by r.created_at desc, r.id)
    from (select id,created_at from pos_private.real_receipts order by created_at desc,id limit 20) r
  ), '[]'::jsonb);
end;
$function$;

create function public.pos_confirm_real_receipt(p_id uuid,p_form jsonb)
returns jsonb language sql set search_path = ''
as $function$ select pos_private.confirm_real_receipt(p_id,p_form); $function$;

create function public.pos_real_receipts_recent()
returns jsonb language sql stable set search_path = ''
as $function$ select pos_private.real_receipts_recent(); $function$;

revoke all on function pos_private.real_receipt_result(uuid) from public, anon, authenticated;
revoke all on function pos_private.confirm_real_receipt(uuid,jsonb), pos_private.real_receipts_recent() from public, anon, authenticated;
revoke all on function public.pos_confirm_real_receipt(uuid,jsonb), public.pos_real_receipts_recent() from public, anon, authenticated;
grant execute on function pos_private.confirm_real_receipt(uuid,jsonb), pos_private.real_receipts_recent() to authenticated;
grant execute on function public.pos_confirm_real_receipt(uuid,jsonb), public.pos_real_receipts_recent() to authenticated;
