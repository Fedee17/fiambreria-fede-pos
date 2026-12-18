create function pos_private.real_products(p_query text, p_offset integer)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  search_text text := lower(btrim(coalesce(p_query, '')));
begin
  perform pos_private.require_manager();
  if length(search_text) > 150 or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'La búsqueda no es válida.' using errcode = '22023';
  end if;

  return (
    with page as (
      select id, code, name, price_cents, active, revision
      from public.pos_products
      where not is_test and (search_text = '' or strpos(lower(name), search_text) > 0
        or strpos(lower(code), search_text) > 0 or strpos(lower(barcode), search_text) > 0)
      order by name, id offset p_offset limit 51
    )
    select jsonb_build_object(
      'products', coalesce((select jsonb_agg(to_jsonb(first_page) order by name, id)
        from (select * from page order by name, id limit 50) first_page), '[]'::jsonb),
      'has_more', (select count(*) = 51 from page)
    )
  );
end;
$$;

create function pos_private.save_real_product_price(p_id uuid, p_revision bigint, p_price_cents bigint, p_active boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  saved public.pos_products%rowtype;
begin
  perform pos_private.require_manager();
  if p_id is null or p_revision is null or p_price_cents is null
    or p_price_cents not between 0 and 9007199254740991 or p_active is null
    or (p_active and p_price_cents = 0) then
    raise exception 'Ingresá un precio mayor que cero para activar el producto.' using errcode = '22023';
  end if;

  update public.pos_products set price_cents = p_price_cents, active = p_active, revision = revision + 1
    where id = p_id and not is_test and revision = p_revision
    returning * into saved;
  if not found then
    raise exception 'El producto cambió o no está disponible.' using errcode = 'P1003';
  end if;
  return jsonb_build_object('id', saved.id, 'name', saved.name, 'price_cents', saved.price_cents,
    'active', saved.active, 'revision', saved.revision);
end;
$$;

create function public.pos_real_products(p_query text, p_offset integer)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.real_products(p_query, p_offset); $$;

create function public.pos_save_real_product_price(p_id uuid, p_revision bigint, p_price_cents bigint, p_active boolean)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.save_real_product_price(p_id, p_revision, p_price_cents, p_active); $$;

revoke all on function pos_private.real_products(text, integer), public.pos_real_products(text, integer),
  pos_private.save_real_product_price(uuid, bigint, bigint, boolean),
  public.pos_save_real_product_price(uuid, bigint, bigint, boolean) from public, anon, authenticated, service_role;
grant execute on function pos_private.real_products(text, integer), public.pos_real_products(text, integer),
  pos_private.save_real_product_price(uuid, bigint, bigint, boolean),
  public.pos_save_real_product_price(uuid, bigint, bigint, boolean) to authenticated;
