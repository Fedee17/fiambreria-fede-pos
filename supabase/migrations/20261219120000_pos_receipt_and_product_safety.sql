-- Receipts and products, safer manual work:
-- * The initial count of a product without configured stock is confirmed line by line.
-- * Manual changes to cost or gain in Productos are recorded with who and when, and an
--   empty average cost no longer turns into zero.
-- * A repeated internal code, barcode or scale PLU is reported by name.

create table pos_private.product_cost_changes (
  id bigint generated always as identity primary key,
  product_id uuid not null references public.pos_products(id) on delete cascade,
  changed_by uuid not null,
  changed_at timestamptz not null default now(),
  average_before_micros bigint,
  average_after_micros bigint,
  last_cost_before_micros bigint,
  last_cost_after_micros bigint,
  gain_before_basis_points bigint,
  gain_after_basis_points bigint
);
create index product_cost_changes_product on pos_private.product_cost_changes (product_id, changed_at desc);
alter table pos_private.product_cost_changes enable row level security;
revoke all on pos_private.product_cost_changes from public, anon, authenticated;

create or replace function pos_private.save_real_product(p_id uuid, p_revision bigint, p_form jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  form record;
  product public.pos_products%rowtype;
  saved public.pos_products%rowtype;
  conflicting_constraint text;
  max_safe constant bigint := 9007199254740991;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'La ficha del producto no es válida.' using errcode = '22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    code text, name text, barcode text, category text, unit_type text, scale_plu text,
    price_cents bigint, active boolean, average_cost_micros bigint,
    last_purchase_cost_micros bigint, gain_basis_points bigint, stock_min_milli bigint
  );
  form.code := nullif(btrim(form.code),'');
  form.name := nullif(btrim(form.name),'');
  form.barcode := nullif(btrim(form.barcode),'');
  form.category := coalesce(nullif(btrim(form.category),''),'Sin clasificar');
  form.scale_plu := nullif(btrim(form.scale_plu),'');
  if form.code is null or length(form.code)>80 or form.name is null or length(form.name)>150
    or length(form.barcode)>80 or length(form.category)>100
    or form.unit_type is null or form.unit_type not in ('unit','kg')
    or form.price_cents is null or form.price_cents not between 0 and max_safe or form.active is null
    or (form.active and form.price_cents=0)
    or form.average_cost_micros not between 0 and max_safe
    or form.last_purchase_cost_micros not between 0 and max_safe
    or form.gain_basis_points not between 0 and max_safe
    or form.stock_min_milli not between 0 and max_safe
    or (form.unit_type='unit' and form.stock_min_milli % 1000 <> 0) then
    raise exception 'Revisá los campos y el precio antes de guardar.' using errcode = '22023';
  end if;
  if form.scale_plu is not null and
     (form.unit_type <> 'kg' or form.scale_plu !~ '^[0-9]{5}$' or form.scale_plu = '00000') then
    raise exception 'El PLU debe tener cinco dígitos y corresponder a un producto por kilo.' using errcode = '22023';
  end if;
  if p_revision is null then
    insert into public.pos_products (
      id, code, name, barcode, category, unit_type, scale_plu, price_cents, active,
      average_cost_micros, last_purchase_cost_micros, gain_basis_points, stock_min_milli, is_test
    ) values (
      p_id, form.code, form.name, form.barcode, form.category, form.unit_type, form.scale_plu,
      form.price_cents, form.active, coalesce(form.average_cost_micros, 0), form.last_purchase_cost_micros,
      form.gain_basis_points, form.stock_min_milli, false
    )
    on conflict (id) do nothing
    returning * into saved;

    if not found then
      -- If the response to the original request was lost, recover the created product.
      select * into saved from public.pos_products where id = p_id and not is_test;
      if not found then
        raise exception 'No se pudo confirmar el alta.' using errcode = 'P1003';
      end if;
    end if;
    return to_jsonb(saved);
  end if;

  select * into product from public.pos_products where id=p_id and not is_test for update;
  if not found or product.revision is distinct from p_revision then
    raise exception 'El producto cambió o no está disponible.' using errcode = 'P1003';
  end if;
  if form.unit_type <> product.unit_type then
    if coalesce(product.stock_milli, 0) <> 0 then
      raise exception 'La unidad de venta está asociada a existencias.' using errcode = 'P1004';
    end if;
    if to_regclass('pos_private.product_pack_links') is not null then
      if exists (select 1 from pos_private.product_pack_links l where l.pack_product_id = p_id or l.unit_product_id = p_id) then
        raise exception 'La unidad de venta está asociada a un pack.' using errcode = 'P1004';
      end if;
    end if;
  end if;
  -- An empty average cost keeps the current one; it never silently becomes zero.
  form.average_cost_micros := coalesce(form.average_cost_micros, product.average_cost_micros, 0);
  if form.average_cost_micros = 0 and coalesce(product.average_cost_micros, 0) > 0
     and coalesce(product.stock_milli, 0) > 0 then
    raise exception 'El costo promedio no puede quedar en cero mientras el producto tenga existencias.'
      using errcode = 'P1007';
  end if;
  if form.average_cost_micros is distinct from product.average_cost_micros
     or form.last_purchase_cost_micros is distinct from product.last_purchase_cost_micros
     or form.gain_basis_points is distinct from product.gain_basis_points then
    insert into pos_private.product_cost_changes (
      product_id, changed_by, average_before_micros, average_after_micros,
      last_cost_before_micros, last_cost_after_micros, gain_before_basis_points, gain_after_basis_points
    ) values (
      product.id, auth.uid(), product.average_cost_micros, form.average_cost_micros,
      product.last_purchase_cost_micros, form.last_purchase_cost_micros, product.gain_basis_points, form.gain_basis_points
    );
  end if;
  update public.pos_products
  set code=form.code, name=form.name, barcode=form.barcode, category=form.category,
      unit_type=form.unit_type, scale_plu=form.scale_plu,
      active=form.active, average_cost_micros=coalesce(form.average_cost_micros,0),
      last_purchase_cost_micros=form.last_purchase_cost_micros, gain_basis_points=form.gain_basis_points,
      stock_min_milli=form.stock_min_milli, revision=revision+1
  where id=product.id returning * into saved;
  if form.price_cents is distinct from product.price_cents then
    update public.pos_products set price_cents = form.price_cents
    where id = product.id returning * into saved;
  end if;
  return to_jsonb(saved);
exception when unique_violation then
  get stacked diagnostics conflicting_constraint = constraint_name;
  if conflicting_constraint = 'pos_products_code_key' then
    raise exception 'Otro producto ya usa ese código interno.' using errcode = 'P1008';
  elsif conflicting_constraint = 'pos_products_barcode_key' then
    raise exception 'Otro producto ya usa ese código de barras.' using errcode = 'P1009';
  elsif conflicting_constraint = 'pos_products_scale_plu_key' then
    raise exception 'Otro producto ya tiene ese PLU de balanza.' using errcode = 'P1006';
  end if;
  raise;
end;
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
      product_id uuid, quantity_milli bigint, invoice_cost_micros bigint, discount_cents bigint, gain_basis_points bigint,
      initialize_stock boolean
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
    -- The initial count is confirmed product by product. The receipt-wide flag is still
    -- accepted from screens published before this change.
    if product.stock_milli is null
       and coalesce(item.initialize_stock, form.initialize_stock) is distinct from true then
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

revoke all on function pos_private.confirm_real_receipt(uuid,jsonb) from public, anon, authenticated;
grant execute on function pos_private.confirm_real_receipt(uuid,jsonb) to authenticated;
