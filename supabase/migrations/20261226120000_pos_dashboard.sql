-- Tablero: business metrics from real sales, receipts and stock. Read only.
-- Sales count on the day they were charged, without what was given back later. Revenue is what the
-- customer paid: each line carries its share of the discount or surcharge of its sale.
-- Profit uses the average cost kept with each sale line, and only lines that have one.

create index pos_sales_created_idx on pos_private.sales (created_at);

create function pos_private.real_dashboard(p_from date, p_to date, p_compare_from date)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  zone constant text := 'America/Argentina/Buenos_Aires';
  today date := (now() at time zone zone)::date;
  starts timestamptz;
  ends timestamptz;
  compare_starts timestamptz;
  compare_ends timestamptz;
  hourly boolean;
  first_sale timestamptz;
  velocity_days numeric;
  figures jsonb;
  stock jsonb;
begin
  perform pos_private.require_manager();
  if p_from is null or p_to is null or p_compare_from is null or p_from < '2000-01-01' or p_to < p_from or p_from > today
    or p_to - p_from > 365 or p_compare_from >= p_from or p_compare_from < '2000-01-01' then
    raise exception 'Revisá las fechas.' using errcode = '22023';
  end if;
  starts := p_from::timestamp at time zone zone;
  -- A range that includes today is compared up to the same time of the day.
  ends := least((p_to + 1)::timestamp at time zone zone, now());
  compare_starts := p_compare_from::timestamp at time zone zone;
  compare_ends := least(compare_starts + (ends - starts), starts);
  hourly := p_from = p_to;

  with lines as materialized (
    select s.id as sale_id, s.created_at >= starts as is_current, s.created_at, s.owner_slot, i.product_id, i.name, i.unit_type,
      i.quantity_milli - coalesce(back.quantity_milli, 0) as quantity_milli,
      (i.subtotal_cents - coalesce(back.amount_cents, 0))::numeric * s.total_cents / s.subtotal_cents as revenue,
      case when i.average_cost_micros > 0
        then (i.quantity_milli - coalesce(back.quantity_milli, 0))::numeric * i.average_cost_micros / 10000000 end as cost,
      case when s.created_at >= starts
        then floor(extract(epoch from s.created_at - starts) / case when hourly then 3600 else 86400 end)
        else floor(extract(epoch from s.created_at - compare_starts) / case when hourly then 3600 else 86400 end)
      end::integer as bucket
    from pos_private.sales s
    join pos_private.sale_items i on i.sale_id = s.id and not i.is_test
    left join lateral (
      select sum(r.quantity_milli) as quantity_milli, sum(r.amount_cents) as amount_cents from pos_private.sale_return_items r
      where r.sale_id = i.sale_id and r.product_id = i.product_id and r.line_number = i.line_number
    ) back on true
    where (s.created_at >= starts and s.created_at < ends) or (s.created_at >= compare_starts and s.created_at < compare_ends)
  ), sold as materialized (select * from lines where quantity_milli > 0),
  products as (
    select l.product_id, (array_agg(l.name order by l.created_at desc))[1] as name, l.unit_type,
      sum(l.quantity_milli) filter (where is_current) as quantity_milli,
      round(sum(revenue) filter (where is_current)) as revenue_cents,
      round(sum(revenue - cost) filter (where is_current)) as profit_cents,
      round(sum(revenue) filter (where is_current and cost is not null)) as costed_cents,
      coalesce(round(sum(revenue) filter (where not is_current)), 0) as previous_cents
    from sold l group by l.product_id, l.unit_type
  ), paid as (
    select p.method, s.created_at >= starts as is_current, p.payable_cents - coalesce((
      select sum(rp.amount_cents) from pos_private.sale_return_payments rp join pos_private.sale_returns r on r.id = rp.return_id
      where r.sale_id = s.id and rp.method = p.method), 0) as amount
    from (select distinct sale_id from sold) kept
    join pos_private.sales s on s.id = kept.sale_id
    join pos_private.sale_payments p on p.sale_id = s.id
  ), received as (
    select pos_private.receipt_supplier_key(r.supplier) as supplier_key, r.supplier, r.received_on, r.received_on >= p_from as is_current,
      coalesce((select sum(i.subtotal_cents) from pos_private.real_receipt_items i where i.receipt_id = r.id), r.declared_total_cents, 0) as amount
    from pos_private.active_real_receipts r
    where r.received_on between p_from and p_to
      or r.received_on between p_compare_from and least(p_compare_from + (least(p_to, today) - p_from), p_from - 1)
  )
  select jsonb_build_object(
    'current', (select jsonb_build_object('sales', count(distinct sale_id), 'revenue_cents', coalesce(round(sum(revenue)), 0),
        'profit_cents', round(sum(revenue - cost)), 'costed_cents', coalesce(round(sum(revenue) filter (where cost is not null)), 0))
      from sold where is_current),
    'previous', (select jsonb_build_object('sales', count(distinct sale_id), 'revenue_cents', coalesce(round(sum(revenue)), 0),
        'profit_cents', round(sum(revenue - cost)), 'costed_cents', coalesce(round(sum(revenue) filter (where cost is not null)), 0))
      from sold where not is_current),
    'series', coalesce((select jsonb_agg(jsonb_build_object('bucket', bucket, 'current', is_current, 'sales', sales,
        'revenue_cents', amount) order by bucket, is_current)
      from (select bucket, is_current, count(distinct sale_id) as sales, round(sum(revenue)) as amount from sold group by 1, 2) b), '[]'),
    'hours', coalesce((select jsonb_agg(jsonb_build_object('weekday', weekday, 'hour', hour, 'sales', sales, 'revenue_cents', amount))
      from (select extract(isodow from created_at at time zone zone)::integer as weekday,
          extract(hour from created_at at time zone zone)::integer as hour,
          count(distinct sale_id) as sales, round(sum(revenue)) as amount
        from sold where is_current group by 1, 2) h), '[]'),
    'products', coalesce((select jsonb_agg(to_jsonb(p) order by p.revenue_cents desc, p.name)
      from (select * from products where revenue_cents is not null order by revenue_cents desc, name limit 300) p), '[]'),
    'categories', coalesce((select jsonb_agg(to_jsonb(c) order by c.revenue_cents desc, c.category)
      from (select coalesce(nullif(btrim(pr.category), ''), 'Sin rubro') as category, sum(p.revenue_cents) as revenue_cents,
          sum(p.profit_cents) as profit_cents, coalesce(sum(p.costed_cents), 0) as costed_cents, sum(p.previous_cents) as previous_cents
        from products p join public.pos_products pr on pr.id = p.product_id
        group by 1 having sum(p.revenue_cents) > 0) c), '[]'),
    'payments', coalesce((select jsonb_agg(to_jsonb(p) order by p.revenue_cents desc, p.method)
      from (select method, coalesce(sum(amount) filter (where is_current), 0) as revenue_cents,
          coalesce(sum(amount) filter (where not is_current), 0) as previous_cents from paid group by method) p
      where p.revenue_cents > 0), '[]'),
    'owners', coalesce((select jsonb_agg(to_jsonb(o) order by o.revenue_cents desc, o.owner_slot)
      from (select owner_slot, coalesce(round(sum(revenue) filter (where is_current)), 0) as revenue_cents,
          count(distinct sale_id) filter (where is_current) as sales,
          coalesce(round(sum(revenue) filter (where not is_current)), 0) as previous_cents from sold group by owner_slot) o
      where o.revenue_cents > 0), '[]'),
    'suppliers', coalesce((select jsonb_agg(to_jsonb(s) order by s.amount_cents desc, s.name)
      from (select (array_agg(supplier order by received_on desc))[1] as name, coalesce(sum(amount) filter (where is_current), 0) as amount_cents,
          count(*) filter (where is_current) as receipts, coalesce(sum(amount) filter (where not is_current), 0) as previous_cents
        from received group by supplier_key) s
      where s.receipts > 0), '[]'),
    'returns', (select jsonb_build_object('count', count(*), 'refund_cents', coalesce(sum(r.refund_cents), 0))
      from pos_private.sale_returns r where r.created_at >= starts and r.created_at < ends)
  ) into figures;

  -- Stock decisions look at the last four weeks whatever the period is, or at the time the
  -- system has been selling if it is shorter (never less than a week).
  select min(s.created_at) into first_sale from pos_private.sales s
  where exists (select from pos_private.sale_items i where i.sale_id = s.id and not i.is_test);
  velocity_days := least(28, greatest(7, extract(epoch from now() - first_sale) / 86400));

  with sold as (
    select i.product_id, max(s.created_at) as last_sold_at,
      sum(i.quantity_milli - coalesce((select sum(r.quantity_milli) from pos_private.sale_return_items r
        where r.sale_id = i.sale_id and r.product_id = i.product_id and r.line_number = i.line_number), 0))
        filter (where s.created_at >= now() - make_interval(secs => (velocity_days * 86400)::double precision)) as quantity_milli
    from pos_private.sales s join pos_private.sale_items i on i.sale_id = s.id and not i.is_test
    where s.created_at >= now() - interval '30 days'
    group by i.product_id
  ), kept as (
    select p.id, p.name, p.unit_type, p.active, p.price_cents, p.stock_milli, p.usual_supplier, sold.last_sold_at,
      sold.quantity_milli / velocity_days as daily_milli,
      coalesce(nullif(p.last_purchase_cost_micros, 0), nullif(p.average_cost_micros, 0)) as cost_micros,
      case when p.stock_milli > 0 and p.average_cost_micros > 0
        then round(p.stock_milli::numeric * p.average_cost_micros / 10000000) end as value_cents
    from public.pos_products p left join sold on sold.product_id = p.id
    where not p.is_test and p.unit_type in ('unit', 'kg')
  ), running_out as (
    select id, name, unit_type, stock_milli, usual_supplier, round(daily_milli) as daily_milli,
      greatest(0, floor(stock_milli / daily_milli)) as days_left
    from kept where active and stock_milli is not null and daily_milli > 0 and stock_milli / daily_milli < 7
  ), below_cost as (
    select id, name, unit_type, price_cents, round(cost_micros / 10000.0) as cost_cents
    from kept where active and price_cents > 0 and price_cents::numeric * 10000 < cost_micros
  ), idle as (
    select id, name, unit_type, stock_milli, value_cents from kept
    where first_sale < now() - interval '30 days' and value_cents > 0 and last_sold_at is null
      and not exists (select from pos_private.real_receipt_items i join pos_private.active_real_receipts r on r.id = i.receipt_id
        where i.product_id = kept.id and r.received_on > today - 30)
  )
  select jsonb_build_object(
    'running_out', jsonb_build_object('count', (select count(*) from running_out), 'products',
      coalesce((select jsonb_agg(to_jsonb(r)) from (select * from running_out order by days_left, daily_milli desc, name limit 50) r), '[]')),
    'below_cost', jsonb_build_object('count', (select count(*) from below_cost), 'products',
      coalesce((select jsonb_agg(to_jsonb(b)) from (select * from below_cost order by cost_cents - price_cents desc, name limit 50) b), '[]')),
    'idle', case when first_sale < now() - interval '30 days' then jsonb_build_object('count', (select count(*) from idle),
      'value_cents', (select coalesce(sum(value_cents), 0) from idle), 'products',
      coalesce((select jsonb_agg(to_jsonb(i)) from (select * from idle order by value_cents desc, name limit 50) i), '[]')) end,
    'stock_value_cents', (select coalesce(sum(value_cents), 0) from kept)
  ) into stock;

  return figures || stock || jsonb_build_object('hourly', hourly, 'until', ends);
end;
$$;

create function public.pos_real_dashboard(p_from date, p_to date, p_compare_from date)
returns jsonb
language sql stable security invoker set search_path = ''
as $$ select pos_private.real_dashboard(p_from, p_to, p_compare_from); $$;

revoke all on function pos_private.real_dashboard(date, date, date), public.pos_real_dashboard(date, date, date)
  from public, anon, authenticated, service_role;
grant execute on function pos_private.real_dashboard(date, date, date), public.pos_real_dashboard(date, date, date) to authenticated;
