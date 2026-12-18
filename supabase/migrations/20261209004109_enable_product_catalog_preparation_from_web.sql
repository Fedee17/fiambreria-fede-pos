-- Applied in production on 2026-12-09 and recorded here afterwards so the repository matches the
-- database. Managers see every product in the test catalog, and a product that is not a TEST-*
-- fixture can be prepared from the web but always stays inactive in the test flow.

create or replace function pos_private.test_catalog()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
begin
  perform pos_private.require_manager();
  return jsonb_build_object(
    'products', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.name, p.id) from public.pos_products p
    ), '[]'),
    'suppliers', coalesce((
      select jsonb_agg(to_jsonb(s) order by s.name, s.id) from pos_private.suppliers s
    ), '[]')
  );
end;
$function$;

create or replace function pos_private.save_test_product(p_id uuid, p_revision bigint, p_form jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  current_product public.pos_products%rowtype;
  saved public.pos_products%rowtype;
  form record;
  resulting_stock bigint;
  plu text;
  conflicting_constraint text;
  test_product boolean;
  price numeric;
  last_cost bigint;
  max_safe constant bigint := 9007199254740991;
begin
  perform pos_private.require_manager();
  if p_id is null or jsonb_typeof(p_form) is distinct from 'object' then
    raise exception 'El producto no es válido.' using errcode = '22023';
  end if;
  select * into form from jsonb_to_record(p_form) as fields(
    code text, barcode text, scale_plu text, name text, category text, unit_type text, price_cents bigint,
    average_cost_micros bigint, gain_basis_points bigint, stock_min_milli bigint, controls_stock boolean, active boolean
  );
  if form.code is null or length(btrim(form.code)) not between 1 and 80
    or form.name is null or length(btrim(form.name)) not between 1 and 150
    or length(btrim(form.barcode)) > 80 or length(btrim(form.category)) > 100
    or form.unit_type is null or form.unit_type not in ('unit', 'kg', 'variable')
    or form.price_cents not between 0 and max_safe
    or form.average_cost_micros not between 0 and max_safe
    or form.gain_basis_points not between 0 and max_safe
    or form.stock_min_milli not between 0 and max_safe
    or form.controls_stock is null or form.active is null then
    raise exception 'Revisá el código interno, nombre e importes del producto.' using errcode = '22023';
  end if;

  select * into current_product from public.pos_products where id = p_id for update;
  if p_revision is distinct from current_product.revision then
    raise exception 'El producto cambió. Volvé a abrir la ficha.' using errcode = 'P1003';
  end if;

  -- Keep existing product identity. Reserve TEST-prefixed fixtures for the pilot.
  test_product := coalesce(current_product.is_test,
    upper(btrim(form.code)) like 'TEST-%' or upper(btrim(form.name)) like 'TEST-%');
  if not test_product then
    form.active := false;
  end if;

  if form.unit_type = 'variable' then
    form.controls_stock := false;
    form.average_cost_micros := null;
    form.gain_basis_points := null;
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

  if p_form ? 'scale_plu' then
    plu := nullif(btrim(form.scale_plu), '');
    if plu is not null then
      if form.unit_type <> 'kg' or plu !~ '^[0-9]{1,5}$' or plu ~ '^0+$' then
        raise exception 'Ingresá un PLU entre 1 y 99999 para un producto por kilo.' using errcode = 'P1005';
      end if;
      plu := lpad(plu, 5, '0');
    end if;
  elsif form.unit_type = 'kg' then
    if p_revision is null then
      plu := substring(btrim(form.code) from '^TEST-PLU-([0-9]{5})$');
      plu := nullif(plu, '00000');
    else
      plu := current_product.scale_plu;
    end if;
  end if;

  last_cost := coalesce(current_product.last_purchase_cost_micros, form.average_cost_micros);
  price := coalesce(pos_private.price_from_cost(last_cost, form.gain_basis_points), form.price_cents);
  if form.unit_type = 'variable' then
    price := 0;
    last_cost := null;
  end if;
  if price is null or price not between 0 and max_safe then
    raise exception 'Completá un precio de venta válido o el costo y la ganancia.' using errcode = '22023';
  end if;

  if p_revision is null then
    insert into public.pos_products (
      id, code, barcode, scale_plu, name, category, unit_type, price_cents, average_cost_micros,
      last_purchase_cost_micros, gain_basis_points, stock_milli, stock_min_milli, active, is_test
    ) values (
      p_id, btrim(form.code), nullif(btrim(form.barcode), ''), plu, btrim(form.name),
      coalesce(nullif(btrim(form.category), ''), 'Sin clasificar'), form.unit_type, price,
      coalesce(form.average_cost_micros, 0), last_cost, form.gain_basis_points, resulting_stock,
      case when form.controls_stock then form.stock_min_milli end, form.active, test_product
    ) returning * into saved;
  else
    update public.pos_products set
      code = btrim(form.code), barcode = nullif(btrim(form.barcode), ''), scale_plu = plu, name = btrim(form.name),
      category = coalesce(nullif(btrim(form.category), ''), 'Sin clasificar'), unit_type = form.unit_type,
      price_cents = price, average_cost_micros = coalesce(form.average_cost_micros, 0),
      last_purchase_cost_micros = last_cost, gain_basis_points = form.gain_basis_points,
      stock_milli = resulting_stock,
      stock_min_milli = case when form.controls_stock then form.stock_min_milli end,
      active = form.active, revision = revision + 1
    where id = p_id returning * into saved;
  end if;
  return to_jsonb(saved);
exception when unique_violation then
  get stacked diagnostics conflicting_constraint = constraint_name;
  if conflicting_constraint = 'pos_products_scale_plu_key' then
    raise exception 'Otro producto ya tiene ese PLU de balanza.' using errcode = 'P1006';
  end if;
  raise exception 'Ya existe un producto con ese código o código de barras.' using errcode = '23505';
end;
$function$;
