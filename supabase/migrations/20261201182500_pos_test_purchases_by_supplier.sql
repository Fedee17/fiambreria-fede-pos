create index pos_purchases_supplier_history_idx on pos_private.purchases(supplier_id, created_at desc, id);

create function pos_private.test_purchases(p_supplier_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform pos_private.require_manager();
  return coalesce((
    select jsonb_agg(to_jsonb(h) order by h.created_at desc, h.id) from (
      select p.id, p.supplier_name, p.document_type, p.document_identity, p.document_date, p.total_cents, p.created_at,
        (select jsonb_agg(to_jsonb(i) - 'purchase_id' order by i.product_name, i.product_id)
          from pos_private.purchase_items i where i.purchase_id = p.id) as items
      from pos_private.purchases p
      where p_supplier_id is null or p.supplier_id = p_supplier_id
      order by p.created_at desc, p.id limit 30
    ) h
  ), '[]');
end;
$$;

create or replace function pos_private.test_purchases()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.test_purchases(null::uuid); $$;

create function public.pos_test_purchases(p_supplier_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.test_purchases(p_supplier_id); $$;

revoke all on function pos_private.test_purchases(uuid), public.pos_test_purchases(uuid)
  from public, anon, authenticated;
grant execute on function pos_private.test_purchases(uuid), public.pos_test_purchases(uuid) to authenticated;
