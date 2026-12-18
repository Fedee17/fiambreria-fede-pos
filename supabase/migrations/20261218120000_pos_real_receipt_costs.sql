-- Real stock receiving: record the invoice cost of each line and update cost and sale price
-- (AGENTS.md §6, rounded up to the hundred pesos like Productos), make the duplicate-document
-- guard independent of how the supplier is typed and aware of the document type (invoice or
-- delivery note), and protect the receipt tables like every other private table.

alter table pos_private.real_receipts enable row level security;
alter table pos_private.real_receipt_documents enable row level security;
alter table pos_private.real_receipt_items enable row level security;
revoke all on pos_private.real_receipts, pos_private.real_receipt_documents, pos_private.real_receipt_items
  from public, anon, authenticated;

-- Cost snapshots. Receipts registered before this migration keep these columns empty.
alter table pos_private.real_receipt_items
  add column invoice_cost_micros bigint check (invoice_cost_micros between 0 and 9007199254740991),
  add column discount_cents bigint check (discount_cents between 0 and 9007199254740991),
  add column subtotal_cents bigint check (subtotal_cents between 0 and 9007199254740991),
  add column effective_cost_micros bigint check (effective_cost_micros between 0 and 9007199254740991),
  add column gain_basis_points bigint check (gain_basis_points between 0 and 9007199254740991),
  add column price_before_cents bigint,
  add column price_after_cents bigint check (price_after_cents between 0 and 9007199254740991),
  add column average_before_micros bigint,
  add column average_after_micros bigint;

-- "Distribuidora Sur", "DISTRIBUIDORA SUR S.A." and "Distribuidora Súr SA" are the same supplier.
create function pos_private.receipt_supplier_key(p_name text)
returns text
language sql immutable strict set search_path = ''
as $function$
  select btrim(regexp_replace(
    regexp_replace(
      regexp_replace(
        translate(upper(replace(p_name, '.', '')), 'ÁÉÍÓÚÜÑÀÈÌÒÙÂÊÎÔÛ', 'AEIOUUNAEIOUAEIOU'),
        '[^A-Z0-9]+', ' ', 'g'),
      '( (SA|SRL|SAS|SAIC|SACI|SAICYF|SAIYC|SCS|SCA|SH|SOCIEDAD ANONIMA|SOCIEDAD DE RESPONSABILIDAD LIMITADA))+ *$', '', 'g'),
    ' +', ' ', 'g'));
$function$;

-- Re-key existing documents. A row whose new key collides with another stays as it was:
-- that pair was already registered twice and must be reviewed by hand.
update pos_private.real_receipt_documents d
set supplier_key = pos_private.receipt_supplier_key(d.supplier_key)
where pos_private.receipt_supplier_key(d.supplier_key) <> d.supplier_key
  and not exists (
    select 1 from pos_private.real_receipt_documents other
    where other.reference = d.reference
      and other.supplier_key <> d.supplier_key
      and pos_private.receipt_supplier_key(other.supplier_key) = pos_private.receipt_supplier_key(d.supplier_key)
  )
  and not exists (
    select 1 from pos_private.real_receipt_documents other
    where other.reference = d.reference
      and other.supplier_key = pos_private.receipt_supplier_key(d.supplier_key)
  );

create index real_receipt_documents_reference on pos_private.real_receipt_documents (reference);

-- An invoice and a delivery note may share a number. Documents registered before this
-- migration have no known type ("unspecified") and still block both types.
alter table pos_private.real_receipts
  add column document_type text check (document_type in ('invoice','delivery_note'));
alter table pos_private.real_receipt_documents
  add column document_type text not null default 'unspecified'
    check (document_type in ('invoice','delivery_note','unspecified'));
alter table pos_private.real_receipt_documents drop constraint real_receipt_documents_pkey;
alter table pos_private.real_receipt_documents add primary key (supplier_key, document_type, reference);

create or replace function pos_private.real_receipt_result(p_id uuid)
returns jsonb
language sql stable set search_path = ''
as $function$
  select jsonb_build_object(
    'id', r.id, 'supplier', r.supplier, 'received_on', r.received_on, 'document_type', r.document_type,
    'declared_total_cents', r.declared_total_cents, 'created_at', r.created_at,
    'documents', (select jsonb_agg(d.reference order by d.reference) from pos_private.real_receipt_documents d where d.receipt_id = r.id),
    'items', (select jsonb_agg(to_jsonb(i) - 'receipt_id' order by i.product_name, i.product_id) from pos_private.real_receipt_items i where i.receipt_id = r.id)
  )
  from pos_private.real_receipts r where r.id = p_id
$function$;

create or replace function pos_private.confirm_real_receipt(p_id uuid, p_form jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  form record;
  receipt pos_private.real_receipts%rowtype;
  item record;
  product public.pos_products%rowtype;
  supplier_name text;
  v_supplier_key text;
  other_supplier text;
  seen uuid[] := '{}';
  next_stock bigint;
  gross numeric;
  subtotal numeric;
  total numeric := 0;
  effective numeric;
  margin bigint;
  price numeric;
  average_after numeric;
  max_safe constant bigint := 9007199254740991;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'Recepción incompleta.' using errcode='22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    supplier text, received_on date, declared_total_cents bigint,
    documents text[], items jsonb, initialize_stock boolean, other_supplier_confirmed boolean, document_type text
  );
  supplier_name := btrim(form.supplier);
  if supplier_name is null or length(supplier_name) not between 1 and 150
     or form.received_on is null or form.received_on not between '2000-01-01'::date and current_date
     or form.document_type is null or form.document_type not in ('invoice','delivery_note')
     or form.declared_total_cents not between 0 and max_safe
     or coalesce(cardinality(form.documents),0) not between 1 and 15
     or exists (select 1 from unnest(form.documents) d where d is null or btrim(d) !~ '^[0-9]{4,5}-[0-9]{8}$')
     or jsonb_typeof(form.items) is distinct from 'array' then
    raise exception 'Revisá el proveedor, la fecha y los comprobantes.' using errcode='22023';
  end if;
  if jsonb_array_length(form.items) not between 1 and 150 then
    raise exception 'Ingresá entre 1 y 150 productos.' using errcode='22023';
  end if;
  v_supplier_key := pos_private.receipt_supplier_key(supplier_name);
  if v_supplier_key = '' then
    raise exception 'Revisá el proveedor, la fecha y los comprobantes.' using errcode='22023';
  end if;

  insert into pos_private.real_receipts(id,operator_id,supplier,received_on,declared_total_cents,request,document_type)
  values(p_id,auth.uid(),supplier_name,form.received_on,form.declared_total_cents,p_form,form.document_type)
  on conflict(id) do nothing;
  if not found then
    select * into receipt from pos_private.real_receipts where id=p_id;
    if receipt.operator_id is distinct from auth.uid() or receipt.request is distinct from p_form then
      raise exception 'La recepción ya se registró con otros datos.' using errcode='P1401';
    end if;
    return pos_private.real_receipt_result(p_id);
  end if;

  -- The same supplier cannot repeat a document of the same type (or one of unknown type).
  if exists (
    select 1 from unnest(form.documents) d
    join pos_private.real_receipt_documents doc on doc.supplier_key = v_supplier_key
      and doc.document_type in (form.document_type, 'unspecified')
      and doc.reference = lpad(ltrim(split_part(btrim(d),'-',1),'0'),
        greatest(4,length(ltrim(split_part(btrim(d),'-',1),'0'))),'0') || '-' || split_part(btrim(d),'-',2)
  ) then
    raise exception 'El comprobante ya se registró para este proveedor.' using errcode='23505';
  end if;

  with refs as (
    select distinct lpad(ltrim(split_part(btrim(d),'-',1),'0'),
      greatest(4,length(ltrim(split_part(btrim(d),'-',1),'0'))),'0') || '-' || split_part(btrim(d),'-',2) as reference
    from unnest(form.documents) d
  )
  select r.supplier into other_supplier
  from refs
  join pos_private.real_receipt_documents doc on doc.reference = refs.reference and doc.supplier_key <> v_supplier_key
    and doc.document_type in (form.document_type, 'unspecified')
  join pos_private.real_receipts r on r.id = doc.receipt_id
  limit 1;
  if other_supplier is not null and form.other_supplier_confirmed is distinct from true then
    raise exception 'El comprobante ya figura en una recepción de %.', other_supplier using errcode='P1403';
  end if;

  insert into pos_private.real_receipt_documents(receipt_id,supplier_key,document_type,reference)
  select p_id, v_supplier_key, form.document_type,
    lpad(ltrim(split_part(btrim(d),'-',1),'0'),
      greatest(4,length(ltrim(split_part(btrim(d),'-',1),'0'))),'0') || '-' || split_part(btrim(d),'-',2)
  from unnest(form.documents) d order by 4;

  -- Packs go first: their price update also sets the price of the linked unit
  -- (pos_products_sync_unit_price_from_pack), so a unit received in the same receipt
  -- keeps the price calculated from its own invoice line.
  for item in
    select * from jsonb_to_recordset(form.items) as i(
      product_id uuid, quantity_milli bigint, invoice_cost_micros bigint, discount_cents bigint, gain_basis_points bigint
    ) order by exists (
      select 1 from pos_private.product_pack_links l where l.pack_product_id = i.product_id
    ) desc, product_id
  loop
    if item.product_id is null or item.product_id = any(seen) then
      raise exception 'Hay un producto repetido en la recepción.' using errcode='22023';
    end if;
    seen := array_append(seen, item.product_id);
    select * into product from public.pos_products where id=item.product_id and not is_test for update;
    if not found or product.unit_type not in ('unit','kg') then
      raise exception 'Un producto ya no está disponible para recibir mercadería.' using errcode='P1102';
    end if;
    if item.quantity_milli is null or item.quantity_milli not between 1 and max_safe
       or (product.unit_type='unit' and item.quantity_milli % 1000 <> 0) then
      raise exception 'Una cantidad no corresponde a la unidad de venta.' using errcode='22023';
    end if;
    if item.invoice_cost_micros is null or item.invoice_cost_micros not between 0 and max_safe
       or coalesce(item.discount_cents, 0) not between 0 and max_safe then
      raise exception 'Revisá el costo y el descuento de cada producto.' using errcode='22023';
    end if;
    if product.stock_milli is null and form.initialize_stock is distinct from true then
      raise exception 'Confirmá el conteo inicial para los artículos sin existencias configuradas.' using errcode='P1402';
    end if;

    -- Same arithmetic as purchases: the item discount is part of the effective unit cost.
    gross := div(item.quantity_milli::numeric * item.invoice_cost_micros + 5000000, 10000000);
    if gross > max_safe or coalesce(item.discount_cents, 0) > gross then
      raise exception 'El descuento o el importe del producto está fuera de rango.' using errcode='22023';
    end if;
    subtotal := gross - coalesce(item.discount_cents, 0);
    total := total + subtotal;
    effective := div(subtotal * 10000000 + div(item.quantity_milli, 2), item.quantity_milli);
    margin := coalesce(item.gain_basis_points, product.gain_basis_points);
    if margin is null or margin not between 0 and max_safe or effective > max_safe then
      raise exception 'Completá la ganancia sobre costo de cada producto.' using errcode='P1404';
    end if;
    -- Sale price comes from the last effective invoice cost, not from the average cost,
    -- rounded up to the next hundred pesos (10000 cents), the same as Productos.
    price := div(pos_private.price_from_cost(effective::bigint, margin) + 9999, 10000) * 10000;
    next_stock := coalesce(product.stock_milli,0) + item.quantity_milli;
    average_after := case
      when coalesce(product.stock_milli, 0) <= 0 then effective
      else div(product.stock_milli::numeric * coalesce(product.average_cost_micros, effective)
        + item.quantity_milli::numeric * effective + div(next_stock, 2), next_stock)
    end;
    if next_stock not between -max_safe and max_safe
       or greatest(price, average_after, total) > max_safe then
      raise exception 'El precio, costo, importe o stock está fuera de rango.' using errcode='22023';
    end if;

    insert into pos_private.real_receipt_items (
      receipt_id, product_id, product_code, product_name, unit_type, quantity_milli, before_milli, after_milli,
      invoice_cost_micros, discount_cents, subtotal_cents, effective_cost_micros, gain_basis_points,
      price_before_cents, price_after_cents, average_before_micros, average_after_micros
    ) values (
      p_id, product.id, product.code, product.name, product.unit_type, item.quantity_milli, product.stock_milli, next_stock,
      item.invoice_cost_micros, coalesce(item.discount_cents, 0), subtotal, effective, margin,
      product.price_cents, price, product.average_cost_micros, average_after
    );
    update public.pos_products set
      stock_milli = next_stock, average_cost_micros = average_after, last_purchase_cost_micros = effective,
      gain_basis_points = margin, price_cents = price, price_auto_updated_at = now(), revision = revision + 1
    where id = product.id;
  end loop;

  if form.declared_total_cents is not null and total <> form.declared_total_cents then
    raise exception 'El total de los comprobantes no coincide con los productos.' using errcode='P1405';
  end if;
  return pos_private.real_receipt_result(p_id);
end;
$function$;

revoke all on function pos_private.receipt_supplier_key(text) from public, anon, authenticated;
revoke all on function pos_private.confirm_real_receipt(uuid,jsonb) from public, anon, authenticated;
grant execute on function pos_private.confirm_real_receipt(uuid,jsonb) to authenticated;
