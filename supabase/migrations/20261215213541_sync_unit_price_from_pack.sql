-- Applied in production on 2026-12-15 under another name and recorded here
-- afterwards so the repository matches the database. The original migration also linked two real
-- catalog products (a pack and its unit); that data insert is not reproduced here because real
-- catalog data stays out of Git.

create table pos_private.product_pack_links (
  pack_product_id uuid primary key references public.pos_products(id) on delete cascade,
  unit_product_id uuid not null unique references public.pos_products(id) on delete cascade,
  units_per_pack integer not null check (units_per_pack > 1),
  check (pack_product_id <> unit_product_id)
);
revoke all on table pos_private.product_pack_links from public, anon, authenticated;

create function pos_private.sync_unit_price_from_pack()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
begin
  update public.pos_products as unit_product
  set price_cents = (ceil(new.price_cents::numeric / (pack_link.units_per_pack::numeric * 100)) * 100)::bigint,
      revision = unit_product.revision + 1
  from pos_private.product_pack_links as pack_link
  where pack_link.pack_product_id = new.id
    and unit_product.id = pack_link.unit_product_id
    and unit_product.is_test = new.is_test
    and unit_product.unit_type = 'unit'
    and unit_product.price_cents is distinct from
      (ceil(new.price_cents::numeric / (pack_link.units_per_pack::numeric * 100)) * 100)::bigint;
  return null;
end;
$function$;
revoke all on function pos_private.sync_unit_price_from_pack() from public, anon, authenticated;

create trigger pos_products_sync_unit_price_from_pack
after update of price_cents on public.pos_products
for each row when (new.price_cents > 0 and new.unit_type = 'unit')
execute function pos_private.sync_unit_price_from_pack();
