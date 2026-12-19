create function pos_private.test_suppliers_with_purchase_totals()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform pos_private.require_manager();

  return coalesce((
    select jsonb_agg(
      to_jsonb(s) || jsonb_build_object(
        'purchase_count', coalesce(t.purchase_count, 0),
        'purchase_total_cents', coalesce(t.total_cents, 0)::text
      ) order by s.name, s.id
    )
    from pos_private.suppliers s
    left join (
      select supplier_id, count(*) as purchase_count, sum(total_cents) as total_cents
      from pos_private.purchases
      group by supplier_id
    ) t on t.supplier_id = s.id
  ), '[]'::jsonb);
end;
$$;

create function public.pos_test_suppliers_with_purchase_totals()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.test_suppliers_with_purchase_totals(); $$;

revoke all on function pos_private.test_suppliers_with_purchase_totals(),
  public.pos_test_suppliers_with_purchase_totals() from public, anon, authenticated;
grant execute on function pos_private.test_suppliers_with_purchase_totals(),
  public.pos_test_suppliers_with_purchase_totals() to authenticated;
