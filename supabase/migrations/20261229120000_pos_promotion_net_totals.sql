-- Promociones: the sales and the discount shown for each promotion leave out what was given back.
-- A line returned in full stops counting; a partial return keeps its share of the discount
-- (half-up to the cent), the same way the refund itself is worked out.

create or replace function pos_private.promotion_json(p pos_private.promotions)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with sold as (
    select i.quantity_milli, i.discount_cents,
      coalesce((select sum(ri.quantity_milli) from pos_private.sale_return_items ri
        where ri.sale_id = i.sale_id and ri.product_id = i.product_id and ri.line_number = i.line_number), 0) as returned_milli
    from pos_private.sale_items i
    where i.promotion_id = p.id
  )
  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'kind', p.kind, 'percent_bp', p.percent_bp,
    'min_quantity_milli', p.min_quantity_milli, 'special_price_cents', p.special_price_cents,
    'group_size', p.group_size, 'categories', to_jsonb(p.categories),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'name', pr.name, 'unit_type', pr.unit_type,
      'price_cents', pr.price_cents) order by pr.name, pr.id), '[]'::jsonb)
      from public.pos_products pr where pr.id = any (p.product_ids)),
    'starts_on', p.starts_on, 'ends_on', p.ends_on, 'weekdays', to_jsonb(p.weekdays),
    'active', p.active, 'revision', p.revision,
    'sold_lines', (select count(*) from sold where returned_milli < quantity_milli),
    'discount_cents', (select coalesce(sum(div(2 * discount_cents * (quantity_milli - returned_milli) + quantity_milli,
      2 * quantity_milli)), 0) from sold where returned_milli < quantity_milli)
  );
$$;
