create index if not exists pos_real_receipt_items_product_idx on pos_private.real_receipt_items(product_id);

create function pos_private.real_stock_detail(p_id uuid,p_offset integer)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare
  product jsonb;
  history jsonb;
begin
  perform pos_private.require_manager();
  if p_id is null or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'No se pudo identificar el producto.' using errcode='22023';
  end if;
  select to_jsonb(p) into product from (
    select id,code,barcode,name,unit_type,active,price_cents,stock_milli,stock_min_milli
    from public.pos_products where id=p_id and not is_test
  ) p;
  if product is null then return null; end if;

  with movements as (
    select 'receipt:' || i.receipt_id::text as id, 'receipt' as kind, r.created_at, r.received_on,
      i.quantity_milli,i.before_milli,i.after_milli,r.supplier as reference,
      (select string_agg(d.reference, ', ' order by d.reference)
       from pos_private.real_receipt_documents d where d.receipt_id=r.id) as documents
    from pos_private.real_receipt_items i join pos_private.real_receipts r on r.id=i.receipt_id
    where i.product_id=p_id
    union all
    select 'sale:' || m.sale_id::text || ':' || m.line_number::text,'sale',s.created_at,null::date,
      m.quantity_milli,m.before_milli,m.after_milli,s.sale_number::text,null::text
    from pos_private.stock_movements m join pos_private.sales s on s.id=m.sale_id
    where m.product_id=p_id
    union all
    select 'adjustment:' || a.id::text,'adjustment',a.created_at,null::date,
      a.quantity_milli,a.before_milli,a.after_milli,a.reason,null::text
    from pos_private.stock_adjustments a where a.product_id=p_id
  ), page as (
    select * from movements order by created_at desc,id offset p_offset limit 26
  )
  select jsonb_build_object(
    'movements',coalesce((select jsonb_agg(to_jsonb(i) order by created_at desc,id)
      from (select * from page order by created_at desc,id limit 25) i), '[]'::jsonb),
    'has_more',(select count(*)=26 from page)
  ) into history;
  return jsonb_build_object('product',product) || history;
end;
$function$;

create function pos_private.real_restock(p_offset integer)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
begin
  perform pos_private.require_manager();
  if p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'Página inválida.' using errcode='22023';
  end if;
  return (
    with tracked as (
      select id,code,name,unit_type,stock_milli,stock_min_milli
      from public.pos_products
      where not is_test and active and unit_type in ('unit','kg') and stock_min_milli is not null
    ), low as (
      select * from tracked where stock_milli <= stock_min_milli
    ), page as (
      select * from low order by stock_milli > 0, name, id offset p_offset limit 5
    )
    select jsonb_build_object(
      'products',coalesce((select jsonb_agg(to_jsonb(page) order by stock_milli > 0,name,id) from page),'[]'::jsonb),
      'count',(select count(*) from low),
      'with_minimum',(select count(*) from tracked),
      'without_stock',(select count(*) from tracked where stock_milli is null)
    )
  );
end;
$function$;

create function public.pos_real_stock_detail(p_id uuid,p_offset integer)
returns jsonb language sql stable set search_path=''
as $function$ select pos_private.real_stock_detail(p_id,p_offset); $function$;

create function public.pos_real_restock(p_offset integer)
returns jsonb language sql stable set search_path=''
as $function$ select pos_private.real_restock(p_offset); $function$;

revoke all on function pos_private.real_stock_detail(uuid,integer), pos_private.real_restock(integer) from public,anon,authenticated;
revoke all on function public.pos_real_stock_detail(uuid,integer), public.pos_real_restock(integer) from public,anon,authenticated;
grant execute on function pos_private.real_stock_detail(uuid,integer), pos_private.real_restock(integer) to authenticated;
grant execute on function public.pos_real_stock_detail(uuid,integer), public.pos_real_restock(integer) to authenticated;
