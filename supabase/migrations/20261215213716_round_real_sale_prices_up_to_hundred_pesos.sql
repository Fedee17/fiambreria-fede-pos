-- Applied in production on 2026-12-15 and recorded here afterwards so the repository matches the
-- database. The original migration ended by rounding the stored price of one real product; that
-- data update is not reproduced here because real catalog data stays out of Git.

-- Real (non-test) sale prices are always rounded up to the next hundred pesos.
create function pos_private.round_real_sale_price_to_hundred()
returns trigger
language plpgsql set search_path = ''
as $function$
begin
  if not new.is_test and new.price_cents > 0 then
    new.price_cents := (ceil(new.price_cents::numeric / 10000) * 10000)::bigint;
  end if;
  return new;
end;
$function$;
revoke all on function pos_private.round_real_sale_price_to_hundred() from public, anon, authenticated;

create trigger pos_products_round_real_sale_price_to_hundred
before insert or update of price_cents on public.pos_products
for each row execute function pos_private.round_real_sale_price_to_hundred();

-- The unit price that follows a pack is rounded to the hundred pesos for real products
-- and to the peso for test products.
create or replace function pos_private.sync_unit_price_from_pack()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
begin
  update public.pos_products as unit_product
  set price_cents = rounded.amount, revision = unit_product.revision + 1
  from pos_private.product_pack_links as pack_link
  cross join lateral (select case when new.is_test then 100 else 10000 end as increment) as step
  cross join lateral (
    select (ceil(new.price_cents::numeric / (pack_link.units_per_pack::numeric * step.increment)) * step.increment)::bigint as amount
  ) as rounded
  where pack_link.pack_product_id = new.id
    and unit_product.id = pack_link.unit_product_id
    and unit_product.is_test = new.is_test
    and unit_product.unit_type = 'unit'
    and unit_product.price_cents is distinct from rounded.amount;
  return null;
end;
$function$;
